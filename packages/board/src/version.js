// Noticas versions are X.Y.Z, each part up to 999. Android numbers a version major × 1,000,000 + minor × 1,000 +
// patch, so a higher version always has a higher code; apps/android/app/build.gradle works it out the same way.
const semver = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export const repository = 'eliaspoveda/noticas';
/** Where GitHub serves a release's APK. @param {string} version */
export const releaseUrl = version => `https://github.com/${repository}/releases/download/v${version}/noticas-${version}.apk`;

/** @param {string} version @returns {number} */
export function versionCode(version) {
  const parts = semver.exec(version);
  if (!parts) throw new Error(`${JSON.stringify(version)} is not a version Android can number: use X.Y.Z, each part up to 999.`);
  const [major, minor, patch] = parts.slice(1).map(Number);
  return major * 1_000_000 + minor * 1_000 + patch;
}
