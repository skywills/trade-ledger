import { ModelsResponseSchema } from "../shared/api.js";
import { useJson } from "./api.js";
export function useDefaultModel() {
  const models = useJson("/api/models", ModelsResponseSchema);
  const profile = models.data?.profiles.find(
    (p) => p.id === models.data?.defaultProfileId,
  );
  if (profile === undefined) return { model: null, models };
  const ready = profile.enabled && profile.compatibility.status === "verified";
  return {
    model: {
      name: profile.name,
      modelId: profile.modelId,
      mode: profile.mode,
      ready,
    },
    models,
  };
}
