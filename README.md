# Planner & Life OS 2027

Two offline-first planner applications converted from standalone single-file HTML apps into **installable Progressive Web Apps (PWAs)** and **native Android apps (Capacitor 9)** with real-time **Firebase Cloud Sync** (Google Sign-In, Email/Password, and Cloud Firestore).

## Live PWAs
- **Ambitious Planner 2027**: https://ambitious-planner-2027.web.app
- **Life OS 2027**: https://life-os-2027-cloud.web.app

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
