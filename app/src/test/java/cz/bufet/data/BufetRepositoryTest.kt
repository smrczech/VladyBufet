package cz.bufet.data

import cz.bufet.AppContainer
import cz.bufet.domain.BackendConfig
import cz.bufet.domain.BufetError
import cz.bufet.domain.BufetException
import cz.bufet.domain.CellKey
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * Parsování odpovědí backendu a mapování chyb. MockWebServer běží na http,
 * proto se kontrola https obchází přes `config.url` s https a přesměrování
 * se testuje přímo na API (viz [redirectIsFollowedAsGet]).
 */
class BufetRepositoryTest {

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun api() = AppContainer.createApi(server.url("/").toString())

    /** Repository, které místo https URL z konfigurace volá MockWebServer. */
    private fun repo(token: String = "tajne"): BufetRepository {
        val api = api()
        val proxied = object : cz.bufet.data.remote.BufetApi {
            override suspend fun state(url: String, token: String, action: String) =
                api.state(server.url("/exec").toString(), token, action)

            override suspend fun add(url: String, token: String, body: cz.bufet.data.remote.AddRequest) =
                api.add(server.url("/exec").toString(), token, body)
        }
        return BufetRepository(proxied) { BackendConfig("https://script.google.com/macros/s/x/exec", token) }
    }

    private fun json(body: String) =
        MockResponse().setHeader("Content-Type", "application/json").setBody(body)

    @Test
    fun `stav listu se převede na doménový model`() = runTest {
        server.enqueue(
            json(
                """
                {"ok":true,"sheetName":"listopad 26","people":["PeťaPie","Kuba"],
                 "items":[
                   {"row":2,"name":"Pivo, Birell, Cola, Cool","price":20,"counts":{"PeťaPie":0,"Kuba":16}},
                   {"row":5,"name":"Výběr z kasičky / platba za cokoliv","price":1,"counts":{"Kuba":150.0}},
                   {"row":6,"name":"Káva","price":12.5,"counts":{"PeťaPie":2.4,"Neznámý":3}}
                 ],
                 "totals":{"PeťaPie":0,"Kuba":470},"newField":"ignored"}
                """.trimIndent()
            )
        )
        val state = repo().loadState()

        assertEquals("listopad 26", state.sheetName)
        assertEquals(listOf("PeťaPie", "Kuba"), state.people)
        assertEquals(listOf(2, 5, 6), state.items.map { it.row })
        assertEquals(16, state.items[0].countFor("Kuba"))
        assertEquals(0, state.items[0].countFor("PeťaPie"))
        assertEquals(150, state.items[1].countFor("Kuba"))
        assertEquals(0, state.items[1].countFor("PeťaPie")) // chybějící osoba = 0
        assertTrue(state.items[1].isPiggyBank)
        assertEquals(12.5, state.items[2].price, 0.0)
        assertEquals(2, state.items[2].countFor("PeťaPie"))
        assertEquals(setOf("PeťaPie", "Kuba"), state.items[2].counts.keys) // jen osoby z hlavičky

        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("state", request.requestUrl!!.queryParameter("action"))
        assertEquals("tajne", request.requestUrl!!.queryParameter("token"))
    }

    @Test
    fun `prázdný list`() = runTest {
        server.enqueue(json("""{"ok":true,"sheetName":"prosinec 26","people":[],"items":[]}"""))
        assertTrue(repo().loadState().isEmpty)
    }

    @Test
    fun `add pošle deltu s ověřovacími údaji a vrátí hodnotu ze serveru`() = runTest {
        server.enqueue(json("""{"ok":true,"value":17}"""))
        val value = repo().add(CellKey("listopad 26", 2, "Pivo, Birell, Cola, Cool", "Kuba"), 1)
        assertEquals(17, value)

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("tajne", request.requestUrl!!.queryParameter("token"))
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("add", body["action"]!!.jsonPrimitive.content)
        assertEquals("listopad 26", body["sheetName"]!!.jsonPrimitive.content)
        assertEquals(2, body["row"]!!.jsonPrimitive.int)
        assertEquals("Pivo, Birell, Cola, Cool", body["item"]!!.jsonPrimitive.content)
        assertEquals("Kuba", body["person"]!!.jsonPrimitive.content)
        assertEquals(1, body["delta"]!!.jsonPrimitive.int)
    }

    @Test
    fun `redirectIsFollowedAsGet`() = runTest {
        // Apps Script na POST odpoví 302 a výsledek vydá na GET z jiné URL.
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url("/echo?x=1")))
        server.enqueue(json("""{"ok":true,"value":3}"""))
        val response = api().add(
            server.url("/exec").toString(), "t",
            cz.bufet.data.remote.AddRequest(sheetName = "s", row = 2, item = "i", person = "p", delta = 1),
        )
        assertEquals(3.0, response.value, 0.0)
        assertEquals("POST", server.takeRequest().method)
        assertEquals("GET", server.takeRequest().method)
    }

    @Test
    fun `chyby backendu`() = runTest {
        server.enqueue(json("""{"ok":false,"error":{"code":"UNAUTHORIZED","message":"Neplatný token."}}"""))
        assertError<BufetError.InvalidConfig> { repo().loadState() }

        server.enqueue(json("""{"ok":false,"error":{"code":"ITEM_MISMATCH","message":"Tabulka se mezitím změnila, obnov data."}}"""))
        val error = assertError<BufetError.Server> { repo().add(CellKey("s", 2, "i", "p"), 1) }
        assertEquals("ITEM_MISMATCH", error.code)
        assertEquals("Tabulka se mezitím změnila, obnov data.", error.detail)
    }

    @Test
    fun `HTML místo JSON (přihlašovací stránka Google) je neplatná konfigurace`() = runTest {
        server.enqueue(MockResponse().setHeader("Content-Type", "text/html").setBody("<!DOCTYPE html><html>Sign in</html>"))
        assertError<BufetError.InvalidConfig> { repo().loadState() }
    }

    @Test
    fun `HTTP 404 je neplatná konfigurace`() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        assertError<BufetError.InvalidConfig> { repo().loadState() }
    }

    @Test
    fun `nedostupný server je chybějící připojení`() = runTest {
        server.shutdown()
        assertError<BufetError.NoConnection> { repo().loadState() }
    }

    @Test
    fun `chybějící nebo nezabezpečená URL a token se odmítnou bez volání`() = runTest {
        val repo = BufetRepository(api()) { BackendConfig("", "") }
        assertError<BufetError.InvalidConfig> { repo.loadState() }
        assertError<BufetError.InvalidConfig> { repo.loadState(BackendConfig("http://example.com/exec", "t")) }
        assertError<BufetError.InvalidConfig> { repo.loadState(BackendConfig("neni url", "t")) }
        assertEquals(0, server.requestCount)
    }

    private inline fun <reified E : BufetError> assertError(block: () -> Unit): E {
        try {
            block()
        } catch (e: BufetException) {
            val error = e.error
            if (error is E) return error
            fail("Čekal jsem ${E::class.simpleName}, ale přišlo $error")
        }
        fail("Čekal jsem výjimku ${E::class.simpleName}")
        throw AssertionError()
    }
}
