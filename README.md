# Noticas

Noticas organizes tasks into categories and lists. The web and Android apps use the same encrypted workspace sync service and JSON backup format.

| App | Documentation |
| --- | --- |
| Web | [Run locally and build for hosting](apps/web/README.md) |
| Android | [Install the APK and build with Gradle](apps/android/README.md) |

Each app's README lists its dependencies, build commands, and tests. Shared database migrations live in [`supabase/migrations/`](supabase/migrations/).

Both builds bundle the workspace model, local storage, backup format, encryption, and sync from [`packages/core/`](packages/core/). The task board, sign-in flow, QR scanner, and regression tests are shared in [`packages/board/`](packages/board/). Android uses its native file picker and share sheet. The installed web app can receive shares in supported browsers.

Choose **About** on the sign-in page or scroll to **About Noticas** in Settings to see the installed version, maker, and license. Update [`VERSION`](VERSION) to set the release version for both builds and Android’s system app info.

## License

Noticas is made by Grupico and is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial use requires separate permission. Third-party dependencies retain their own licenses.
