# Noticas

Noticas organizes tasks into categories and lists. The web and Android apps use the same encrypted workspace sync service and JSON backup format.

| App | Documentation |
| --- | --- |
| Web | [Run locally and build for hosting](apps/web/README.md) |
| Android | [Install the APK and build with Gradle](apps/android/README.md) |

Each app's README lists its dependencies, build commands, and tests. Shared database migrations live in [`supabase/migrations/`](supabase/migrations/).

Both builds bundle the workspace model, local storage, backup format, encryption, and sync from [`packages/core/`](packages/core/). The task board, sign-in flow, and regression tests are shared in [`packages/board/`](packages/board/). Android adds its native file picker, share sheet, and QR scanner.
