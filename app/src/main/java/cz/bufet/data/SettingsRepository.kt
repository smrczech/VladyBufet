package cz.bufet.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import cz.bufet.domain.BackendConfig
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

val Context.settingsDataStore: DataStore<Preferences> by preferencesDataStore(name = "settings")

/** Lokální nastavení: oblíbená osoba, URL backendu a token (výchozí hodnoty z BuildConfig). */
class SettingsRepository(
    private val dataStore: DataStore<Preferences>,
    private val defaults: BackendConfig,
) {
    val favorite: Flow<String?> = dataStore.data.map { it[FAVORITE] }

    val config: Flow<BackendConfig> = dataStore.data.map {
        BackendConfig(
            url = it[BACKEND_URL] ?: defaults.url,
            token = it[TOKEN] ?: defaults.token,
        )
    }

    suspend fun currentConfig(): BackendConfig = config.first()

    suspend fun setFavorite(name: String?) {
        dataStore.edit { prefs ->
            if (name == null) prefs.remove(FAVORITE) else prefs[FAVORITE] = name
        }
    }

    suspend fun saveConfig(config: BackendConfig) {
        dataStore.edit { prefs ->
            prefs[BACKEND_URL] = config.url.trim()
            prefs[TOKEN] = config.token.trim()
        }
    }

    private companion object {
        val FAVORITE = stringPreferencesKey("favorite_person")
        val BACKEND_URL = stringPreferencesKey("backend_url")
        val TOKEN = stringPreferencesKey("token")
    }
}
