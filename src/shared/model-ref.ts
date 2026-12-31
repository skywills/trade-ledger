/**
 * The wire provider a local OpenAI-compatible endpoint is wired under.
 *
 * The app's adapter identity is `openai` (the OpenAI chat-completions
 * vocabulary), but the pinned bundled `openai` provider carries only
 * `openai-responses` models, so nax-ai has no same-protocol sibling to template
 * a hand-declared `openai-completions` entry from and refuses the override.
 * `openrouter` is an existing model in the bundled catalog whose provider does
 * carry `openai-completions`, and nax-ai's own documentation uses it for
 * openai-completions overrides. The gateway owns the real base URL and auth, so
 * no request ever reaches the OpenRouter service. No provider id is invented.
 */
export const LOCAL_OPENAI_COMPATIBLE_PROVIDER = "openrouter";

/**
 * Maps the app's adapter identity to the provider id the wire understands.
 *
 * Only `openai` + `openai-completions` needs remapping (the rule above); a
 * profile pinned to any other provider/protocol pair keeps its own id, so e.g.
 * `openai`/`openai-responses` still templates off the bundled `openai` models.
 */
export function wireProviderId(profile: {
  provider: string;
  protocol: string;
}): string {
  if (
    profile.provider === "openai" &&
    profile.protocol === "openai-completions"
  ) {
    return LOCAL_OPENAI_COMPATIBLE_PROVIDER;
  }
  return profile.provider;
}

/** The nax-agent model string a session for this profile is pinned to. */
export function modelRefFor(profile: {
  provider: string;
  protocol: string;
  modelId: string;
}): string {
  return `${wireProviderId(profile)}/${profile.modelId}`;
}
