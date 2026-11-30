package cz.bufet.data

import cz.bufet.data.remote.AddRequest
import cz.bufet.data.remote.ApiErrorDto
import cz.bufet.data.remote.BufetApi
import cz.bufet.data.remote.StateResponse
import cz.bufet.domain.BackendConfig
import cz.bufet.domain.BufetError
import cz.bufet.domain.BufetException
import cz.bufet.domain.CellKey
import cz.bufet.domain.Item
import cz.bufet.domain.SheetState
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.SerializationException
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import retrofit2.HttpException
import java.io.IOException
import kotlin.math.roundToInt

class BufetRepository(
    private val api: BufetApi,
    private val config: suspend () -> BackendConfig,
) {
    /** Načte aktivní list s aktuálně uloženou konfigurací. */
    suspend fun loadState(): SheetState = loadState(config())

    /** Načte aktivní list se zadanou konfigurací (i pro „Otestovat spojení“). */
    suspend fun loadState(config: BackendConfig): SheetState = call {
        val url = config.validUrl()
        val response = api.state(url, config.token.trim())
        if (!response.ok) throw response.error.toException()
        response.toDomain()
    }

    /** Přičte [delta] k buňce a vrátí novou hodnotu ze serveru. */
    suspend fun add(key: CellKey, delta: Int): Int = call {
        val config = config()
        val url = config.validUrl()
        val response = api.add(
            url,
            config.token.trim(),
            AddRequest(
                sheetName = key.sheetName,
                row = key.row,
                item = key.itemName,
                person = key.person,
                delta = delta,
            ),
        )
        if (!response.ok) throw response.error.toException()
        response.value.roundToInt()
    }

    private fun BackendConfig.validUrl(): String {
        val trimmed = url.trim()
        if (trimmed.isEmpty() || token.isBlank()) {
            throw BufetException(BufetError.InvalidConfig("chybí URL backendu nebo token."))
        }
        val parsed = trimmed.toHttpUrlOrNull()
        if (parsed == null || !parsed.isHttps) {
            throw BufetException(BufetError.InvalidConfig("URL musí začínat https://."))
        }
        return trimmed
    }

    private inline fun <T> call(block: () -> T): T = try {
        block()
    } catch (e: BufetException) {
        throw e
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        throw BufetException(mapError(e), e)
    }

    companion object {
        fun mapError(e: Throwable): BufetError = when (e) {
            is HttpException -> when (e.code()) {
                401, 403, 404 -> BufetError.InvalidConfig(
                    "backend nenalezen nebo nepřístupný (HTTP ${e.code()}). " +
                        "Zkontroluj URL a nasazení s přístupem „Kdokoli“."
                )
                else -> BufetError.Server("HTTP_${e.code()}", "Server vrátil chybu HTTP ${e.code()}.")
            }
            is SerializationException -> BufetError.InvalidConfig(
                "odpověď není JSON – zkontroluj URL webové aplikace (končí na /exec) " +
                    "a přístup „Kdokoli“."
            )
            is IllegalArgumentException -> BufetError.InvalidConfig("neplatná URL backendu.")
            is IOException -> BufetError.NoConnection
            else -> BufetError.Server("INTERNAL", e.message ?: e.toString())
        }
    }
}

internal fun ApiErrorDto?.toException(): BufetException {
    val code = this?.code.orEmpty()
    val message = this?.message.orEmpty()
    val error = when (code) {
        "UNAUTHORIZED" -> BufetError.InvalidConfig("neplatný token.")
        "CONFIG" -> BufetError.InvalidConfig(message.ifBlank { "backend není nastavený." })
        else -> BufetError.Server(code.ifBlank { "UNKNOWN" }, message.ifBlank { "Neznámá chyba serveru." })
    }
    return BufetException(error)
}

internal fun StateResponse.toDomain(): SheetState = SheetState(
    sheetName = sheetName,
    people = people,
    items = items.map { dto ->
        Item(
            row = dto.row,
            name = dto.name,
            price = dto.price,
            counts = people.associateWith { person ->
                (dto.counts[person] ?: 0.0).roundToInt().coerceAtLeast(0)
            },
        )
    },
)
