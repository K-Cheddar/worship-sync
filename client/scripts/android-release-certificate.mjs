export const normalizeAndroidReleaseCertificateSha256 = (value) => {
  if (typeof value !== "string") return null;
  const fingerprint = value.trim();
  if (!/^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(fingerprint)) return null;
  return fingerprint.replace(/:/g, "").toLowerCase();
};

export const requireAndroidReleaseCertificateSha256 = (value) => {
  const fingerprint = normalizeAndroidReleaseCertificateSha256(value);
  if (!fingerprint) {
    throw new Error(
      "Heroku web builds require VITE_ANDROID_RELEASE_CERT_SHA256 to match the official Android signing certificate.",
    );
  }
  return fingerprint;
};
