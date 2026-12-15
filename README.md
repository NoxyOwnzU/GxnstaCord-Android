# GxnstaCord — Android browser + audio-panel starter

## What's included
- Built-in Android WebView browser with address/search bar, back, forward, and refresh.
- Persistent **G AUDIO** floating button over the browser content; tapping it opens the bottom-sheet control panel.
- Panel UI for loudness, app-owned effect-chain toggle, 10-band EQ placeholder, reverb toggle, microphone level monitor, and WebRTC status.
- Android microphone permission flow and local input-level meter.
- WebRTC dependency and bounded reconnect/ICE-restart controller scaffold.

## Important: implementation status
This is a **starter source project**, not a finished audio processor or a completed calling app.
- The loudness, EQ, and reverb controls are UI/state scaffolding. A DSP/audio-routing engine still needs to be implemented and connected.
- The browser uses Android WebView. The floating button remains visible over pages inside GxnstaCord, not over other apps.
- WebRTC requires a signaling server, remote peer, and STUN/TURN configuration before real calls can connect.
- The bypass toggle controls only GxnstaCord's own future effect chain. It does not alter Discord, other apps, or their audio safeguards.
- It does not provide a Discord microphone injector or region-changing bypass.

## Build using Android Studio
1. Open this folder in Android Studio.
2. Install Android SDK Platform 35.
3. Sync Gradle.
4. Choose **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
5. Debug APK: `app/build/outputs/apk/debug/app-debug.apk`.

## Build from Termux
Termux alone does not include the Android SDK. You need a working Android SDK installation (for example, one installed by an Android IDE app) and must set `ANDROID_HOME` and `ANDROID_SDK_ROOT` to that SDK path. Then install JDK 17 and Gradle 8.9 and run:
```bash
gradle assembleDebug
```
The exact SDK path depends on the Android IDE/environment installed on your device.

## Project structure
```text
GxnstaCord-Android/
  app/src/main/AndroidManifest.xml
  app/src/main/java/app/gxnsta/cord/MainActivity.kt
  app/src/main/java/app/gxnsta/cord/WebRtcReconnectController.kt
  app/build.gradle.kts
  build.gradle.kts
  settings.gradle.kts
  gradle.properties
```
