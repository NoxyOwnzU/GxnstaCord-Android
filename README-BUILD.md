# GxnstaCord Android (5.4.0)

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

## Modes (5.4.0) — pick with the ⋯ button > Mode
- Lite (default): fast. Only the mic/voice fixes (no browser noise-suppress/echo/AGC fighting, audio kept alive, region-change guard). No panel.
- Full: everything (panel, loud engine, LOUD BYPASS button). Heavier on phones.
- Safe: plain Discord, no scripts.


## NOXYKA LOUD+ preset

The source includes a new **NOXYKA LOUD+** voice preset. It uses moderate input gain,
voice-presence shaping, compression, de-essing and the existing peak limiter
(set to -2 dB). It is designed to improve perceived voice loudness and intelligibility
without disabling peak protection. The preset is available in the existing preset selector.
