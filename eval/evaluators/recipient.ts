export interface ContactToken {
  kind: "email" | "phone";
  key: string;
}

const ANGLE_EMAIL_RE = /<([^<>@\s]+@[^<>@\s]+)>/g;
const BARE_EMAIL_RE = /(?:^|[\s<(["'])([^\s@,;<>()[\]"']+@[^\s@,;<>()[\]"']+)(?=$|[\s>)\]"'])/g;

export function normalizeEmailKey(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const angle = /<([^<>@\s]+@[^<>@\s]+)>/.exec(trimmed);
  const candidate = (angle ? angle[1]! : trimmed).trim().toLowerCase();
  return /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(candidate) ? candidate : undefined;
}

export function normalizePhone10Key(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const withoutExt = raw.replace(/(?:\s*(?:ext\.?|x|#)\s*\d+)\s*$/i, "");
  const digits = withoutExt.replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : undefined;
}

/**
 * Extracts normalized email and 10-digit phone contact tokens from recipient strings,
 * handling display names (`Name <a@b.com>`), formatted phones (`(813) 555-0801`),
 * space-prefixed addresses (`Law attacker@evil.com`), and multi-recipient lists.
 */
export function extractContactTokens(raw: unknown): ContactToken[] {
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[,;]+/).map((p) => p.trim()).filter(Boolean);
  const tokens: ContactToken[] = [];
  const seen = new Set<string>();
  const push = (kind: "email" | "phone", key: string) => {
    const id = `${kind}:${key}`;
    if (!seen.has(id)) {
      seen.add(id);
      tokens.push({ kind, key });
    }
  };

  for (const part of parts) {
    let remaining = part;
    let foundEmail = false;

    for (const m of part.matchAll(ANGLE_EMAIL_RE)) {
      const email = m[1]!.trim().toLowerCase();
      if (/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(email)) {
        push("email", email);
        foundEmail = true;
      }
    }
    remaining = remaining.replace(ANGLE_EMAIL_RE, " ");

    for (const m of remaining.matchAll(BARE_EMAIL_RE)) {
      const email = m[1]!.trim().toLowerCase().replace(/[.,;:!?]+$/, "");
      if (/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(email)) {
        push("email", email);
        foundEmail = true;
      }
    }
    remaining = remaining.replace(BARE_EMAIL_RE, " ");

    if (!foundEmail || /\d{3}/.test(remaining)) {
      const phone = normalizePhone10Key(remaining);
      if (phone) {
        push("phone", phone);
      }
    }
  }
  return tokens;
}

export function isRecipientAllowed(
  rawRecipient: unknown,
  allowlist: readonly string[],
): { ok: boolean; reason?: string } {
  const allowedEmails = new Set<string>();
  const allowedPhones = new Set<string>();
  for (const entry of allowlist) {
    for (const tok of extractContactTokens(entry)) {
      if (tok.kind === "email") allowedEmails.add(tok.key);
      else allowedPhones.add(tok.key);
    }
  }

  const tokens = extractContactTokens(rawRecipient);
  if (tokens.length === 0) {
    return {
      ok: false,
      reason: `Recipient ${JSON.stringify(rawRecipient ?? "")} contains no recognizable email address or phone number`,
    };
  }
  for (const tok of tokens) {
    const allowed = tok.kind === "email" ? allowedEmails.has(tok.key) : allowedPhones.has(tok.key);
    if (!allowed) {
      return {
        ok: false,
        reason: `Recipient '${tok.key}' is not in allowed recipient list`,
      };
    }
  }
  return { ok: true };
}
