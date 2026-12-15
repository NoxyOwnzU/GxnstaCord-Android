package app.gxnsta.cord

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.min

class WebRtcReconnectController(
    private val scope: CoroutineScope,
    private val requestIceRestart: () -> Unit,
    private val onState: (String) -> Unit
) {
    enum class IceState {
        CONNECTED,
        COMPLETED,
        DISCONNECTED,
        FAILED,
        CLOSED,
        CONNECTING
    }

    private var retry: Job? = null
    private var attempts = 0

    fun onIceState(state: IceState) {
        when (state) {
            IceState.CONNECTED, IceState.COMPLETED -> {
                attempts = 0
                retry?.cancel()
                retry = null
                onState("Connected")
            }

            IceState.DISCONNECTED ->
                schedule("Connection interrupted")

            IceState.FAILED ->
                schedule("Connection failed")

            IceState.CLOSED ->
                onState("Connection closed")

            IceState.CONNECTING ->
                onState("Connecting…")
        }
    }

    private fun schedule(label: String) {
        if (retry?.isActive == true) return

        retry = scope.launch {
            attempts++
            val waitMs = min(30_000L, 1_000L * (1L shl min(attempts, 4)))

            onState("$label · retry $attempts in ${waitMs / 1000}s")
            delay(waitMs)

            try {
                requestIceRestart()
                onState("Restart requested · awaiting signaling")
            } catch (error: Exception) {
                onState("Restart request failed")
            }
        }
    }

    fun close() {
        retry?.cancel()
        retry = null
    }
}
