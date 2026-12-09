export const AUTHORIZATION_SHADOW_FACTS = Symbol.for("worshipsync.authorizationShadowFacts");

export const copyAuthorizationShadowFacts = (source, target) => {
  const facts = source?.[AUTHORIZATION_SHADOW_FACTS];
  if (facts) Object.defineProperty(target, AUTHORIZATION_SHADOW_FACTS, { value: facts });
  return target;
};
