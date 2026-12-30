#!/usr/bin/env bash
# Deletes everything deploy.sh made, by deleting its resource group.
set -euo pipefail

GROUP="${GROUP:-outlier-rg}"
die() { echo "Error: $*" >&2; exit 1; }

command -v az >/dev/null || die "Azure CLI is missing."
az account show -o none 2>/dev/null || die "You are not signed in. Run: az login"
TAG=$(az group show -n "$GROUP" --query "tags.app" -o tsv 2>/dev/null) || { echo "There is no resource group called $GROUP. Nothing to delete."; exit 0; }
[ "$TAG" = "outlier" ] || die "$GROUP was not made by deploy.sh, so this script won't delete it."

echo "These will be deleted for good:"
az resource list -g "$GROUP" --query "[].{Name:name, Type:type}" -o table
echo
read -r -p "Type the group name ($GROUP) to delete it: " ANSWER
[ "$ANSWER" = "$GROUP" ] || { echo "Stopped. Nothing was deleted."; exit 0; }

az group delete -n "$GROUP" --yes
echo "Deleted $GROUP and everything in it."
