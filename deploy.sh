#!/usr/bin/env bash
# Puts Outlier on Azure Container Apps.
#
#   IMAGE=docker.io/YOURNAME/outlier:1 ./deploy.sh
#   CHECK=1 ./deploy.sh        only looks; creates nothing
#   LOCATION=southeastasia IMAGE=... ./deploy.sh        picks the region yourself
#
# Everything before the yes/no question only reads from your account.
set -euo pipefail

GROUP="${GROUP:-outlier-rg}"
APP="${APP:-outlier}"
ENVIRONMENT="${APP}-env"
IMAGE="${IMAGE:-}"

die() { echo "Error: $*" >&2; exit 1; }
flat() { tr '[:upper:]' '[:lower:]' | tr -d ' \r'; }

command -v az >/dev/null || die "Azure CLI is missing. Install it, or use shell.azure.com, which has it."
SUBSCRIPTION=$(az account show --query name -o tsv 2>/dev/null) || die "You are not signed in. Run: az login"
echo "Subscription: $SUBSCRIPTION"

# Regions: what the subscription allows, narrowed to where Container Apps exists.
SERVICE=$(az provider show -n Microsoft.App \
  --query "resourceTypes[?resourceType=='managedEnvironments'].locations[]" -o tsv | flat)
[ -n "$SERVICE" ] || die "Container Apps is not available to this subscription."
ALLOWED=$(az policy assignment list --query "[?parameters].parameters.values(@)[].value[]" -o tsv 2>/dev/null | flat || true)

USABLE=""
for region in $ALLOWED; do
  if grep -qx "$region" <<<"$SERVICE"; then USABLE="$USABLE $region"; fi
done

if [ -n "${LOCATION:-}" ]; then
  LOCATION=$(flat <<<"$LOCATION")
  grep -qx "$LOCATION" <<<"$SERVICE" || die "Container Apps does not run in $LOCATION."
  if [ -n "$USABLE" ] && ! grep -qw "$LOCATION" <<<"$USABLE"; then
    die "Your subscription does not allow $LOCATION. Allowed here:$USABLE"
  fi
elif [ -n "$USABLE" ]; then
  # Closest to India first, then whatever the subscription allows.
  for region in centralindia southindia jioindiawest uaenorth southeastasia eastasia $USABLE; do
    if grep -qw "$region" <<<"$USABLE"; then LOCATION=$region; break; fi
  done
else
  die "Couldn't read a list of allowed regions. In the Azure portal open Policy > Assignments >
'Allowed resource deployment regions', then run this again with LOCATION=one-of-them."
fi
echo "Regions you can use:${USABLE:- (list not readable, using yours)}"

STATE=$(az group show -n "$GROUP" --query "tags.app" -o tsv 2>/dev/null || echo "none")
if [ "$STATE" != "none" ] && [ "$STATE" != "outlier" ]; then
  die "A resource group called $GROUP exists and this script did not make it. Set GROUP=another-name."
fi

cat <<INFO

This will create or update, in $LOCATION:
  Resource group              $GROUP          free
  Container Apps environment  $ENVIRONMENT         free on the Consumption plan, logs off
  Container app               $APP             0.25 vCPU, 0.5 GiB, 0 to 1 copies
  Image                       ${IMAGE:-(none given)}

Expected cost: \$0 a month for normal use.
  The free allowance covers about 200 hours of play a month, shared with any
  other container apps in this subscription. After that it is about \$0.03 an
  hour, or about \$14 a month if it never slept. Asleep, it costs nothing.
  Rates are for US regions and can differ a little in yours.

INFO

if [ -n "${CHECK:-}" ]; then echo "Check only. Nothing was created."; exit 0; fi
[ -n "$IMAGE" ] || die "Give the image to run, such as IMAGE=docker.io/YOURNAME/outlier:1 (see README.md)."
read -r -p "Create these on Azure? Type yes to continue: " ANSWER
[ "$ANSWER" = "yes" ] || { echo "Stopped. Nothing was created."; exit 0; }

az provider register -n Microsoft.App --wait
az group create -n "$GROUP" -l "$LOCATION" --tags app=outlier -o none
if ! az containerapp env show -n "$ENVIRONMENT" -g "$GROUP" -o none 2>/dev/null; then
  az containerapp env create -n "$ENVIRONMENT" -g "$GROUP" -l "$LOCATION" --logs-destination none -o none
fi
if az containerapp show -n "$APP" -g "$GROUP" -o none 2>/dev/null; then
  az containerapp update -n "$APP" -g "$GROUP" --image "$IMAGE" --min-replicas 0 --max-replicas 1 -o none
else
  # One copy at most: rooms live in memory, so a second copy would not know them.
  az containerapp create -n "$APP" -g "$GROUP" --environment "$ENVIRONMENT" --image "$IMAGE" \
    --ingress external --target-port 3000 --cpu 0.25 --memory 0.5Gi \
    --min-replicas 0 --max-replicas 1 --revisions-mode single -o none
fi

HOST=$(az containerapp show -n "$APP" -g "$GROUP" --query properties.configuration.ingress.fqdn -o tsv)
echo
echo "Outlier is at https://$HOST"
echo "The first visit after a quiet spell can take about half a minute."
echo "To remove everything: ./teardown.sh"
