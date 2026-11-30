package cz.bufet.data.remote

import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Query
import retrofit2.http.Url

/** Apps Script Web App – URL je dynamická (z nastavení), proto @Url. */
interface BufetApi {
    @GET
    suspend fun state(
        @Url url: String,
        @Query("token") token: String,
        @Query("action") action: String = "state",
    ): StateResponse

    @POST
    suspend fun add(
        @Url url: String,
        @Query("token") token: String,
        @Body body: AddRequest,
    ): AddResponse
}

@Serializable
data class ApiErrorDto(val code: String = "", val message: String = "")

@Serializable
data class StateResponse(
    val ok: Boolean = false,
    val error: ApiErrorDto? = null,
    val sheetName: String = "",
    val people: List<String> = emptyList(),
    val items: List<ItemDto> = emptyList(),
    val totals: Map<String, Double> = emptyMap(),
)

@Serializable
data class ItemDto(
    val row: Int,
    val name: String,
    val price: Double,
    // Double kvůli robustnosti – v buňce může někdo ručně zapsat i desetinné číslo.
    val counts: Map<String, Double> = emptyMap(),
)

@Serializable
data class AddRequest(
    val action: String = "add",
    val sheetName: String,
    val row: Int,
    val item: String,
    val person: String,
    val delta: Int,
)

@Serializable
data class AddResponse(
    val ok: Boolean = false,
    val error: ApiErrorDto? = null,
    val value: Double = 0.0,
)
