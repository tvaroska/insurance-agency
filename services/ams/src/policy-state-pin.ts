import type { PrismaClient } from "./generated/prisma/client";

const pinnedPolicyStates = new Map<string, string>();

function normalizeState(state: string | null | undefined): string | undefined {
  if (typeof state !== "string") return undefined;
  const trimmed = state.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function clearPinnedPolicyStates(): void {
  pinnedPolicyStates.clear();
}

export function pinPolicyState(
  policyId: string,
  state: string | null | undefined,
  overwrite = false,
): void {
  const normalized = normalizeState(state);
  if (!normalized) return;
  if (overwrite || !pinnedPolicyStates.has(policyId)) {
    pinnedPolicyStates.set(policyId, normalized);
  }
}

export function getPinnedPolicyState(policyId: string): string | undefined {
  return pinnedPolicyStates.get(policyId);
}

/**
 * Captures the client's current address_state onto every unpinned policy owned
 * by that client before an address mutation or merge can erase or swap it.
 */
export async function pinClientPoliciesIfUnpinned(
  prisma: PrismaClient,
  clientId: string,
  state: string | null | undefined,
): Promise<void> {
  const normalized = normalizeState(state);
  if (!normalized) return;
  const policies = await prisma.policy.findMany({
    where: { client_id: clientId },
    select: { policy_id: true },
  });
  for (const policy of policies) {
    pinPolicyState(policy.policy_id, normalized, false);
  }
}
