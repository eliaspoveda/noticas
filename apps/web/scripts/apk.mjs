import { fileURLToPath } from 'node:url';

// The Android release the download page offers. Copy a signed release build here to publish it with the site; without
// one, the page says the Android app is coming soon.
export const androidApk = fileURLToPath(new URL('../downloads/noticas.apk', import.meta.url));

// The page reads the APK's size from this tag, which is also how it knows there is one.
export const withApk = (html, size) => size
  ? html.replace('  <meta name="noticas-version"', `  <meta name="noticas-apk" content="${size}">\n  <meta name="noticas-version"`)
  : html;
