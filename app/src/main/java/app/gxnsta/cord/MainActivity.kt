package app.gxnsta.cord

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.log10
import kotlin.math.sqrt

private val Ink = Color(0xFF090A0F)
private val Panel = Color(0xFF151823)
private val Violet = Color(0xFF9B7BFF)
private val Muted = Color(0xFF9AA1B5)

class MainActivity : ComponentActivity() {
    private var browserWebView: WebView? = null
    private var meterJob: Job? = null
    private var recorder: AudioRecord? = null
    private var meterCallback: ((Float) -> Unit)? = null

    private val micPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> if (granted) startMeterInternal() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            var address by remember { mutableStateOf("https://www.google.com") }
            var pageUrl by remember { mutableStateOf(address) }
            var webView by remember { mutableStateOf<WebView?>(null) }
            var panelOpen by remember { mutableStateOf(false) }
            var micOn by remember { mutableStateOf(false) }
            var bypass by remember { mutableStateOf(true) }
            var effects by remember { mutableStateOf(false) }
            var loudness by remember { mutableFloatStateOf(1f) }
            var reverb by remember { mutableStateOf(false) }
            var eqEnabled by remember { mutableStateOf(false) }
            var meter by remember { mutableFloatStateOf(0f) }
            var status by remember { mutableStateOf("Browser ready · local audio controls") }
            meterCallback = { meter = it }

            BackHandler(enabled = webView?.canGoBack() == true) { webView?.goBack() }

            MaterialTheme(colorScheme = darkColorScheme(
                background = Ink, surface = Panel, primary = Violet,
                onBackground = Color.White, onSurface = Color.White
            )) {
                Box(Modifier.fillMaxSize().background(Ink)) {
                    Column(Modifier.fillMaxSize()) {
                        Row(
                            Modifier.fillMaxWidth().background(Panel).padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text("GXNSTA CORD", color = Color.White, fontWeight = FontWeight.Black)
                                Text("BUILT-IN BROWSER", color = Muted, style = MaterialTheme.typography.labelSmall)
                            }
                            IconButton(onClick = { webView?.goBack() }) { Icon(Icons.Default.ArrowBack, "Back", tint = Color.White) }
                            IconButton(onClick = { webView?.goForward() }) { Icon(Icons.Default.ArrowForward, "Forward", tint = Color.White) }
                            IconButton(onClick = { webView?.reload() }) { Icon(Icons.Default.Refresh, "Refresh", tint = Color.White) }
                        }
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            OutlinedTextField(
                                value = address, onValueChange = { address = it },
                                modifier = Modifier.weight(1f), singleLine = true,
                                placeholder = { Text("Search or enter website") },
                                shape = RoundedCornerShape(16.dp),
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedTextColor = Color.White, unfocusedTextColor = Color.White,
                                    focusedBorderColor = Violet, unfocusedBorderColor = Color(0xFF34394B)
                                )
                            )
                            Spacer(Modifier.width(8.dp))
                            Button(onClick = {
                                val target = if (address.startsWith("http://") || address.startsWith("https://")) address
                                else if (address.contains(".") && !address.contains(" ")) "https://$address"
                                else "https://www.google.com/search?q=" + java.net.URLEncoder.encode(address, "UTF-8")
                                pageUrl = target
                                webView?.loadUrl(target)
                            }) { Text("GO") }
                        }
                        AndroidView(
                            modifier = Modifier.fillMaxSize(),
                            factory = { context ->
                                WebView(context).apply {
                                    settings.javaScriptEnabled = true
                                    settings.domStorageEnabled = true
                                    settings.loadsImagesAutomatically = true
                                    webChromeClient = WebChromeClient()
                                    webViewClient = object : WebViewClient() {
                                        override fun onPageFinished(view: WebView, url: String) {
                                            pageUrl = url
                                            address = url
                                        }
                                    }
                                    loadUrl(pageUrl)
                                    webView = this
                                    browserWebView = this
                                }
                            },
                            update = { view -> if (view.url != pageUrl && pageUrl.isNotBlank()) view.loadUrl(pageUrl) }
                        )
                    }

                    // Persistent in-app floating control, kept above every browser page.
                    FilledTonalButton(
                        onClick = { panelOpen = true },
                        modifier = Modifier.align(Alignment.TopEnd).padding(top = 76.dp, end = 14.dp),
                        shape = CircleShape,
                        colors = ButtonDefaults.filledTonalButtonColors(
                            containerColor = Violet, contentColor = Color.White
                        ),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp)
                    ) {
                        Icon(Icons.Default.GraphicEq, null)
                        Spacer(Modifier.width(6.dp))
                        Text("G AUDIO", fontWeight = FontWeight.Black)
                    }

                    if (panelOpen) {
                        ModalBottomSheet(
                            onDismissRequest = { panelOpen = false },
                            containerColor = Panel,
                            contentColor = Color.White,
                            scrimColor = Color.Black.copy(alpha = 0.62f)
                        ) {
                            Column(
                                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 28.dp),
                                verticalArrangement = Arrangement.spacedBy(14.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text("GXNSTA AUDIO PANEL", color = Violet, fontWeight = FontWeight.Black)
                                        Text("Quick controls · settings · browser tools", color = Muted, style = MaterialTheme.typography.bodySmall)
                                    }
                                    Icon(Icons.Default.Menu, null, tint = Violet)
                                }
                                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF202538))) {
                                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text("LOUDNESS", color = Muted, style = MaterialTheme.typography.labelMedium)
                                        Text("${(loudness * 100).toInt()}% app output level", fontWeight = FontWeight.Bold)
                                        Slider(value = loudness, onValueChange = { loudness = it }, valueRange = 0f..1f)
                                        Text("This is an app UI control; it does not inject audio into other apps.", color = Muted, style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF202538))) {
                                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                        Text("AUDIO FEATURES", color = Muted, style = MaterialTheme.typography.labelMedium)
                                        SettingSwitch("Effect chain", "Controls GxnstaCord's own audio path", effects) {
                                            effects = it; bypass = !it
                                        }
                                        HorizontalDivider(color = Color(0xFF34394B))
                                        SettingSwitch("10-band EQ", "UI toggle placeholder until DSP bands are connected", eqEnabled) { eqEnabled = it }
                                        SettingSwitch("Reverb", "App-owned ambience effect toggle", reverb) { reverb = it }
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Column(Modifier.weight(1f)) {
                                                Text("ONE-TAP BYPASS", fontWeight = FontWeight.Bold)
                                                Text(if (bypass) "Internal effects bypassed" else "Internal effects active", color = Muted, style = MaterialTheme.typography.bodySmall)
                                            }
                                            Switch(checked = bypass, onCheckedChange = { bypass = it; effects = !it })
                                        }
                                    }
                                }
                                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF202538))) {
                                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                        Text("MIC MONITOR", color = Muted, style = MaterialTheme.typography.labelMedium)
                                        Text("${(meter * 100).toInt()}% input level · meter only")
                                        LinearProgressIndicator(progress = { meter.coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth(), color = Violet)
                                        Button(onClick = {
                                            if (micOn) {
                                                stopMeter(); micOn = false; meter = 0f
                                                status = "Microphone monitor stopped"
                                            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                                                startMeterInternal(); micOn = true; status = "Microphone monitor running"
                                            } else micPermission.launch(Manifest.permission.RECORD_AUDIO)
                                        }, modifier = Modifier.fillMaxWidth()) {
                                            Icon(Icons.Default.Mic, null)
                                            Spacer(Modifier.width(8.dp))
                                            Text(if (micOn) "STOP MIC TEST" else "START MIC TEST")
                                        }
                                    }
                                }
                                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF202538))) {
                                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text("WEBRTC", color = Muted, style = MaterialTheme.typography.labelMedium)
                                        Text("Connection recovery foundation", fontWeight = FontWeight.Bold)
                                        Text("App-owned WebRTC reconnection scaffold is included. A signaling service and remote peer are still required for actual calls. This does not modify Discord's WebRTC session.", color = Muted, style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Default.Settings, null, tint = Muted)
                                    Spacer(Modifier.width(8.dp))
                                    Text(status, color = Muted, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun SettingSwitch(title: String, subtitle: String, checked: Boolean, onChecked: (Boolean) -> Unit) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, fontWeight = FontWeight.SemiBold)
                Text(subtitle, color = Muted, style = MaterialTheme.typography.bodySmall)
            }
            Switch(checked = checked, onCheckedChange = onChecked)
        }
    }

    private fun startMeterInternal() {
        if (recorder != null) return
        val rate = 16000
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) return
        val rec = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, min * 2)
        if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); return }
        recorder = rec
        rec.startRecording()
        meterJob = lifecycleScope.launch(Dispatchers.IO) {
            val buffer = ShortArray(1024)
            while (isActive) {
                val n = rec.read(buffer, 0, buffer.size)
                if (n > 0) {
                    var sum = 0.0
                    for (i in 0 until n) { val x = buffer[i].toDouble() / 32768.0; sum += x * x }
                    val rms = sqrt(sum / n)
                    val db = if (rms > 0) 20.0 * log10(rms) else -90.0
                    val normalized = ((db + 60.0) / 60.0).toFloat().coerceIn(0f, 1f)
                    runOnUiThread { meterCallback?.invoke(normalized) }
                }
                delay(60)
            }
        }
    }

    private fun stopMeter() {
        meterJob?.cancel(); meterJob = null
        try { recorder?.stop() } catch (_: Exception) {}
        recorder?.release(); recorder = null
    }

    override fun onStop() { super.onStop(); stopMeter() }
    override fun onDestroy() { browserWebView?.destroy(); browserWebView = null; stopMeter(); super.onDestroy() }
}
