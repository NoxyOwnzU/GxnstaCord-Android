package app.gxnsta.cord

import org.webrtc.PeerConnection
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.min

/**
 * Safe reconnect helper for an app-owned WebRTC PeerConnection.
 * Signaling (offer/answer + ICE candidate exchange) must be implemented by the app's server.
 * Does not hook, modify, or bypass another app's voice stack.
 */
class WebRtcReconnectController(
    private val scope: CoroutineScope,
    private val peer: () -> PeerConnection?,
    private val onState: (String) -> Unit
) {
    private var retry: Job? = null
    private var attempts = 0

    fun onIceState(state: PeerConnection.IceConnectionState) {
        when (state) {
            PeerConnection.IceConnectionState.CONNECTED,
            PeerConnection.IceConnectionState.COMPLETED -> {
                attempts = 0
                retry?.cancel()
                onState("Connected")
            }
            PeerConnection.IceConnectionState.DISCONNECTED -> schedule("Connection interrupted")
            PeerConnection.IceConnectionState.FAILED -> {
                onState("ICE failed · requesting restart")
                try { peer()?.restartIce() } catch (_: Exception) {}
                schedule("Reconnecting")
            }
            PeerConnection.IceConnectionState.CLOSED -> onState("Connection closed")
            else -> onState("Connecting…")
        }
    }

    private fun schedule(label: String) {
        if (retry?.isActive == true) return
        retry = scope.launch {
            attempts++
            val waitMs = min(30_000L, 1_000L * (1L shl min(attempts, 4)))
            onState("$label · retry ${attempts} in ${waitMs / 1000}s")
            delay(waitMs)
            // ICE restart requires signaling a new offer to the remote peer.
            try { peer()?.restartIce() } catch (_: Exception) {}
            onState("ICE restart requested · awaiting signaling")
        }
    }

    fun close() { retry?.cancel(); retry = null }
}
