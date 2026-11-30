package cz.bufet.domain

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Odesílání změn počtů s optimistickou aktualizací.
 *
 * - [add] hned zvýší [pending] (UI zobrazuje počet ze serveru + pending).
 * - Kliky na stejnou buňku se během [debounceMs] sčítají a pošlou jako jedna delta.
 * - Požadavky se posílají sekvenčně (jeden po druhém), nic se neztratí.
 * - Po odpovědi se zavolá [onConfirmed] s hodnotou ze serveru a delta se z pending odečte.
 * - Při chybě se delta z pending odečte (změna se vrátí) a zavolá se [onFailed].
 *
 * Volat z jednoho vlákna (Main), [scope] má být single-threaded (viewModelScope).
 */
class CountSync(
    private val scope: CoroutineScope,
    private val debounceMs: Long = 500L,
    private val send: suspend (key: CellKey, delta: Int) -> Int,
    private val onConfirmed: (key: CellKey, value: Int) -> Unit,
    private val onFailed: (key: CellKey, delta: Int, error: Throwable) -> Unit,
) {
    private val _pending = MutableStateFlow<Map<CellKey, Int>>(emptyMap())

    /** Změny, které ještě server nepotvrdil (neodeslané i právě odesílané). */
    val pending: StateFlow<Map<CellKey, Int>> = _pending.asStateFlow()

    private val unsent = mutableMapOf<CellKey, Int>()
    private val timers = mutableMapOf<CellKey, Job>()
    private val sendMutex = Mutex()

    fun add(key: CellKey, delta: Int) {
        if (delta == 0) return
        _pending.update { it.plusDelta(key, delta) }
        unsent[key] = (unsent[key] ?: 0) + delta
        timers.remove(key)?.cancel()
        timers[key] = scope.launch {
            delay(debounceMs)
            timers.remove(key)
            flush(key)
        }
    }

    /** Okamžitě odešle všechny čekající změny (např. při odchodu z aplikace). */
    fun flushAll() {
        val keys = timers.keys.toList()
        keys.forEach { timers.remove(it)?.cancel() }
        keys.forEach { key -> scope.launch { flush(key) } }
    }

    private suspend fun flush(key: CellKey) = sendMutex.withLock {
        val delta = unsent.remove(key) ?: return@withLock
        if (delta == 0) return@withLock
        try {
            val value = send(key, delta)
            onConfirmed(key, value)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            onFailed(key, delta, e)
        } finally {
            _pending.update { it.plusDelta(key, -delta) }
        }
    }

    private fun Map<CellKey, Int>.plusDelta(key: CellKey, delta: Int): Map<CellKey, Int> {
        val next = (this[key] ?: 0) + delta
        return if (next == 0) this - key else this + (key to next)
    }
}
