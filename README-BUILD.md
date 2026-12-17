# GxnstaCord Android (5.2.0)

WebView app: Discord web + the GxnstaCord scripts (LOUD BYPASS, anti-cut, region-change-safe voice).

## Build
- GitHub Actions: push this folder to a repo (include the hidden .github folder) > Actions > "Build GxnstaCord APK" > Run workflow > download artifact GxnstaCord-debug-apk.
- Android Studio: open folder > Build > Build APK(s).
- CLI: JDK 17 + Android SDK 34 + Gradle >= 8.7: `gradle assembleDebug`.

## If you see a blank / black screen or "unsupported browser"
- The app now shows a GXNSTACORD loading screen, then an error message with Reload / Safe mode buttons if Discord can't load.
- The small ⋯ button (bottom-right) opens: Reload, Safe mode (loads Discord WITHOUT our scripts), Clear cache, Show log. Send the log text if it still fails.
- Two failed starts in a row switch safe mode on automatically.
- The browser ID now copies your phone's real WebView version (an old fixed version is what triggers "unsupported browser"). Update "Android System WebView" / Chrome in the Play Store if it still complains.

Not compiled here (no Android SDK in my sandbox). Equicord client mods are extension-only. Third-party Discord clients/mods are against Discord's Terms of Service.
