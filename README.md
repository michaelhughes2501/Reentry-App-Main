# ReentryApp

A web app supporting reentry into the community after incarceration.

## Quick start

```bash
npm install
npm start          # http://localhost:3000
```

Open in VS Code and press **F5** to run with the debugger attached.

See [`CLAUDE.md`](./CLAUDE.md) for a project map and conventions.

## Google Play (Android app)

The Android app is a Capacitor shell (`android/`, package `com.feloniousapps.reentryapp`)
that opens the hosted site set in `capacitor.config.json` (`server.url`, currently
`https://reentry-app-main.onrender.com`). Change that address if the app is hosted elsewhere.

Member safety Play asks for:

- Sign-up requires confirming 18+ and accepting the Terms (`terms_accepted_at` is stored).
- Report any post, job, housing listing or member; block members (hidden both ways).
  Admins listed in `ADMIN_EMAILS` review reports under Profile > Open reports
  (possible-minor reports first) and can remove the item.
- Profile > Delete my account (password required) deletes the member and everything they posted.
- Public pages: `/privacy`, `/terms`, `/child-safety`, `/delete-account`.
- Database: run `npm run migrate` once against Neon to add `migrations/002_member_safety.sql`.

Build the release bundle on a PC with Android Studio (JDK 21, Node 22):

```powershell
npm ci
copy <android-signing folder>\reentry-app-upload.jks android\
copy <android-signing folder>\reentry-app-keystore.properties android\keystore.properties
npm run android:sync
cd android
.\gradlew bundleRelease
```

Bundle: `android\app\build\outputs\bundle\release\app-release.aab`. Raise `versionCode`
in `android/app/build.gradle` for every upload. App icon source: `resources/icon.png`.
