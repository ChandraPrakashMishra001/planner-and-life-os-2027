# Planner & Life OS 2027

Two offline-first planner applications converted from standalone single-file HTML apps into **installable Progressive Web Apps (PWAs)** and **native Android apps (Capacitor 9)** with real-time **Firebase Cloud Sync** (Google Sign-In, Email/Password, and Cloud Firestore).

## Downloads
- **Android APKs**: [Latest GitHub Release](https://github.com/ChandraPrakashMishra001/planner-and-life-os-2027/releases/latest) (`Ambitious-Planner-2027.apk` & `Life-OS-2027.apk`)
- **Ambitious Planner 2027 (PWA)**: https://ambitious-planner-2027.web.app
- **Life OS 2027 (PWA)**: https://life-os-2027-cloud.web.app

## Automatic Updates on Push (GitHub Actions)
This repo includes [`.github/workflows/deploy-and-release.yml`](.github/workflows/deploy-and-release.yml), which builds both Android APKs on every push to `main` or `v*` tag (e.g. `v1.0.1`).

To enable **automatic Firebase Hosting deploys** and **signed in-place APK releases** (matching your Google Sign-In SHA-1), add these two optional repository secrets under **GitHub → Settings → Secrets and variables → Actions**:
1. **`ANDROID_KEYSTORE_BASE64`** — base64 of your local debug keystore so CI builds keep the exact same signature:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\.android\debug.keystore")) | Set-Clipboard
   ```
   *(Paste into the secret; never commit the `.keystore` file.)*
2. **`FIREBASE_SERVICE_ACCOUNT`** — JSON key for a Firebase service account with Hosting Admin + Firebase Rules Admin permissions (from Firebase Console → Project Settings → Service accounts).

Android APKs also include an in-app update checker in **Settings → Cloud sync** (`Check for updates`) that checks `releases/latest` and links directly to the new `.apk` download.

## Project Structure
```text
.
├── apps/
│   ├── ambitious-planner/   # Capacitor Android + PWA (com.planner2027.ambitious)
│   └── life-os/             # Capacitor Android + PWA (com.planner2027.lifeos)
├── firebase/
│   ├── firestore.rules      # Owner-only per-app Firestore security rules
│   └── firestore.indexes.json
├── Ambitious Planner 2027/  # Original untouched HTML app
├── Life OS 2027/            # Original untouched HTML app
├── firebase.json            # Multi-site Hosting, Auth, and Firestore config
└── .firebaserc              # Firebase project: planner-and-life-os-2027
```

## Key Features
- **Offline-first architecture**: `localStorage` remains the fast local store; service workers (`sw.js` v4) cache app shells offline while keeping `index.html`, `cloud-sync.js`, and `firebase-config.js` network-first so updates land immediately.
- **Cloud Sync (`cloud-sync.js`)**:
  - Real-time Firestore sync isolated per user at `/users/{uid}/apps/{appId}`
  - Google Sign-In (popup/redirect on web; native `@capacitor-firebase/authentication` inside Android APKs) + Email/Password with password reset
  - Safe first-link conflict prompt (choose **Use cloud copy** vs **Keep this device & upload**)
- **Android WebView performance tuning**:
  - Disables heavy SVG `feDisplacementMap` liquid-glass filters and continuous background canvas loops (`sky.js` / `sparks.js`) on Android/mobile for smooth 60+ fps scrolling and instant touch response
  - Hardware-accelerated WebView with `touch-action: manipulation`

## Local Setup & Commands

### Deploy PWAs / Rules
```powershell
npx -y firebase-tools@latest deploy --only hosting,firestore:rules --project planner-and-life-os-2027
```

### Rebuild Android APKs (requires JDK 21 & Android SDK 37)
```powershell
# Ambitious Planner 2027
cd apps/ambitious-planner
npm install
npx cap copy android
cd android
.\gradlew.bat assembleDebug

# Life OS 2027
cd apps/life-os
npm install
npx cap copy android
cd android
.\gradlew.bat assembleDebug
```

> Note: Debug APKs use the local debug keystore (`~/.android/debug.keystore`). To publish to Google Play, generate a release keystore and add its SHA-1/SHA-256 fingerprint in Firebase Console. Also ensure `local.properties` points to your local Android SDK path.

## Credits
Built by **Chandra Prakash Mishra**.
Original planner concepts & embedded assets retain their respective credits inside each app's `How to open it.txt`.
