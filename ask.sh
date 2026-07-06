#!/bin/bash
# Ask a question about the NAS document archive using Claude Code + your
# existing Claude Pro/subscription account — NOT the Anthropic API/Console.
# No wrapper server, no API key, no billing.
#
# Usage: ./ask.sh "What RFIs are there about footings?"

set -euo pipefail

MOUNT_POINT="/Users/karthi/smb-poc/mnt"
QUESTION="${1:?Usage: ./ask.sh \"your question\"}"

if [ ! -d "$MOUNT_POINT" ]; then
  echo "SMB mount not found at $MOUNT_POINT — mount it first." >&2
  exit 1
fi

claude --model claude-opus-4-8 \
  --add-dir "$MOUNT_POINT" \
  --allowedTools "Read,Glob,Grep" \
  -p "You are analyzing a construction project's document archive mounted at $MOUNT_POINT over a real SMB network share. Folders include Bidding, Billings, Change Orders, Closeouts, Contract, Correspondence, Daily Reports, Inspection Requests, Meetings, Plans and Specs, Proposals, Purchase Orders, RFIs, Safety, Schedule, Subcontractors, Submittals, and Testing & Reports. Use Glob/Grep to find relevant files under $MOUNT_POINT, then Read them directly. Cite the file path(s) you used. Question: $QUESTION"
