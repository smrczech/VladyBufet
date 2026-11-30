package cz.bufet

import android.app.Application
import android.content.Context
import cz.bufet.data.BufetRepository
import cz.bufet.data.SettingsRepository
import cz.bufet.data.remote.BufetApi
import cz.bufet.data.settingsDataStore
import cz.bufet.domain.BackendConfig
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.create
import java.util.concurrent.TimeUnit

class BufetApp : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}

/** Ruční DI – jedna instance závislostí pro celou aplikaci. */
class AppContainer(context: Context) {
    val settings = SettingsRepository(
        dataStore = context.settingsDataStore,
        defaults = BackendConfig(BuildConfig.DEFAULT_BACKEND_URL, BuildConfig.DEFAULT_TOKEN),
    )

    val repository = BufetRepository(createApi(), settings::currentConfig)

    companion object {
        val json = Json {
            ignoreUnknownKeys = true
            encodeDefaults = true
            explicitNulls = false
        }

        // Apps Script odpovídá přesměrováním (302) na script.googleusercontent.com,
        // OkHttp ho sleduje automaticky (POST → GET, jak Apps Script očekává).
        fun createApi(baseUrl: String = "https://script.google.com/"): BufetApi {
            val client = OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .build()
            return Retrofit.Builder()
                .baseUrl(baseUrl)
                .client(client)
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create()
        }
    }
}
