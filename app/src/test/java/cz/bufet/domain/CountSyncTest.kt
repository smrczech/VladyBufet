package cz.bufet.domain

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class CountSyncTest {

    private val magnum = CellKey("listopad 26", 3, "Magnum", "Kuba")
    private val pivo = CellKey("listopad 26", 2, "Pivo", "Kuba")

    private class Recorder {
        val sent = mutableListOf<Pair<CellKey, Int>>()
        val confirmed = mutableListOf<Pair<CellKey, Int>>()
        val failed = mutableListOf<Pair<CellKey, Int>>()
    }

    private fun TestScope.sync(
        rec: Recorder,
        send: suspend (CellKey, Int) -> Int = { _, d -> 10 + d },
    ) = CountSync(
        scope = this, // ne backgroundScope – na ten advanceUntilIdle nečeká
        debounceMs = 500,
        send = { k, d -> rec.sent += k to d; send(k, d) },
        onConfirmed = { k, v -> rec.confirmed += k to v },
        onFailed = { k, d, _ -> rec.failed += k to d },
    )

    @Test
    fun `změna se hned projeví v pending a po odpovědi zmizí`() = runTest {
        val rec = Recorder()
        val sync = sync(rec)
        sync.add(magnum, 1)
        assertEquals(mapOf(magnum to 1), sync.pending.value)

        advanceTimeBy(501)
        runCurrent()
        assertEquals(listOf(magnum to 1), rec.sent)
        assertEquals(listOf(magnum to 11), rec.confirmed)
        assertTrue(sync.pending.value.isEmpty())
    }

    @Test
    fun `rychlé kliky se sloučí do jedné delty`() = runTest {
        val rec = Recorder()
        val sync = sync(rec)
        repeat(5) {
            sync.add(magnum, 1)
            advanceTimeBy(100)
        }
        sync.add(magnum, -1)
        assertEquals(mapOf(magnum to 4), sync.pending.value)
        advanceUntilIdle()
        assertEquals(listOf(magnum to 4), rec.sent)
    }

    @Test
    fun `plus a minus, které se vyruší, nic neposílají`() = runTest {
        val rec = Recorder()
        val sync = sync(rec)
        sync.add(magnum, 1)
        sync.add(magnum, -1)
        advanceUntilIdle()
        assertTrue(rec.sent.isEmpty())
        assertTrue(sync.pending.value.isEmpty())
    }

    @Test
    fun `požadavky se posílají sekvenčně a kliky během odesílání se neztratí`() = runTest {
        val rec = Recorder()
        val gate = CompletableDeferred<Unit>()
        var running = 0
        var maxRunning = 0
        val sync = sync(rec) { _, d ->
            running++
            maxRunning = maxOf(maxRunning, running)
            gate.await()
            running--
            100 + d
        }
        sync.add(magnum, 1)
        sync.add(pivo, 1)
        advanceTimeBy(501)
        runCurrent()
        // Během čekání na odpověď další klik na Magnum.
        sync.add(magnum, 1)
        assertEquals(mapOf(magnum to 2, pivo to 1), sync.pending.value)

        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(1, maxRunning)
        assertEquals(listOf(magnum to 1, pivo to 1, magnum to 1), rec.sent)
        assertTrue(sync.pending.value.isEmpty())
    }

    @Test
    fun `při chybě se změna vrátí a ohlásí`() = runTest {
        val rec = Recorder()
        val sync = sync(rec) { _, _ -> throw IOException("offline") }
        sync.add(magnum, 1)
        sync.add(magnum, 1)
        advanceUntilIdle()
        assertEquals(listOf(magnum to 2), rec.failed)
        assertTrue(rec.confirmed.isEmpty())
        assertTrue(sync.pending.value.isEmpty())
    }

    @Test
    fun `flushAll odešle čekající změny hned`() = runTest {
        val rec = Recorder()
        val sync = sync(rec)
        sync.add(magnum, 3)
        sync.flushAll()
        runCurrent()
        assertEquals(listOf(magnum to 3), rec.sent)
        advanceUntilIdle()
        assertEquals(1, rec.sent.size)
    }
}
