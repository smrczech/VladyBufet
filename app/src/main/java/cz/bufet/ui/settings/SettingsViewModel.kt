package cz.bufet.ui.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import cz.bufet.BufetApp
import cz.bufet.data.BufetRepository
import cz.bufet.data.SettingsRepository
import cz.bufet.domain.BackendConfig
import cz.bufet.domain.BufetException
import cz.bufet.domain.message
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class SettingsUiState(
    val loaded: Boolean = false,
    val url: String = "",
    val token: String = "",
    val testing: Boolean = false,
    val testResult: TestResult? = null,
)

sealed interface TestResult {
    val text: String

    data class Success(override val text: String) : TestResult
    data class Failure(override val text: String) : TestResult
}

class SettingsViewModel(
    private val settings: SettingsRepository,
    private val repository: BufetRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(SettingsUiState())
    val state: StateFlow<SettingsUiState> = _state.asStateFlow()

    /** Načte uloženou konfiguraci (při každém otevření obrazovky – zahodí neuložené úpravy). */
    fun reload() {
        viewModelScope.launch {
            val config = settings.currentConfig()
            _state.value = SettingsUiState(loaded = true, url = config.url, token = config.token)
        }
    }

    fun onUrlChange(value: String) = _state.update { it.copy(url = value, testResult = null) }

    fun onTokenChange(value: String) = _state.update { it.copy(token = value, testResult = null) }

    fun testConnection() {
        val config = currentConfig()
        _state.update { it.copy(testing = true, testResult = null) }
        viewModelScope.launch {
            val result = try {
                val sheet = repository.loadState(config)
                TestResult.Success(
                    "Spojení funguje – list „${sheet.sheetName}“, " +
                        "osob: ${sheet.people.size}, položek: ${sheet.items.size}."
                )
            } catch (e: BufetException) {
                TestResult.Failure(e.error.message)
            }
            _state.update { it.copy(testing = false, testResult = result) }
        }
    }

    fun save(onSaved: () -> Unit) {
        val config = currentConfig()
        viewModelScope.launch {
            settings.saveConfig(config)
            onSaved()
        }
    }

    private fun currentConfig() = _state.value.let { BackendConfig(it.url.trim(), it.token.trim()) }

    companion object {
        val Factory = viewModelFactory {
            initializer {
                val app = this[APPLICATION_KEY] as BufetApp
                SettingsViewModel(app.container.settings, app.container.repository)
            }
        }
    }
}
