package cz.bufet.ui.main

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import cz.bufet.BufetApp
import cz.bufet.data.BufetRepository
import cz.bufet.data.SettingsRepository
import cz.bufet.domain.BufetError
import cz.bufet.domain.BufetException
import cz.bufet.domain.CellKey
import cz.bufet.domain.CountSync
import cz.bufet.domain.Item
import cz.bufet.domain.SheetState
import cz.bufet.domain.applyOrder
import cz.bufet.domain.initialPerson
import cz.bufet.domain.message
import cz.bufet.domain.orderItems
import cz.bufet.domain.totalPrice
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class MainUiState(
    /** První načítání (zatím nejsou žádná data). */
    val isLoading: Boolean = true,
    /** Obnova vyvolaná pull-to-refresh. */
    val isRefreshing: Boolean = false,
    val sheet: SheetState? = null,
    /** Chyba zobrazená přes celou obrazovku (jen když nejsou data). */
    val error: BufetError? = null,
    val favorite: String? = null,
    val currentPerson: String? = null,
    /** Pořadí řádků pro každou osobu – přepočítá se jen při načtení nebo přepnutí osoby. */
    val orders: Map<String, List<Int>> = emptyMap(),
    /** Neodeslané / nepotvrzené změny (optimistická aktualizace). */
    val pending: Map<CellKey, Int> = emptyMap(),
) {
    fun count(item: Item, person: String): Int {
        val sheetName = sheet?.sheetName ?: return item.countFor(person)
        val key = CellKey(sheetName, item.row, item.name, person)
        return (item.countFor(person) + (pending[key] ?: 0)).coerceAtLeast(0)
    }

    fun itemsFor(person: String): List<Item> = applyOrder(sheet?.items.orEmpty(), orders[person])

    fun totalFor(person: String): Double = totalPrice(sheet?.items.orEmpty()) { count(it, person) }
}

sealed interface MainEvent {
    data class ShowError(val message: String, val retry: (() -> Unit)?) : MainEvent
}

class MainViewModel(
    private val repository: BufetRepository,
    private val settings: SettingsRepository,
) : ViewModel() {

    private val state = MutableStateFlow(MainUiState())

    private val sync = CountSync(
        scope = viewModelScope,
        send = { key, delta -> repository.add(key, delta) },
        onConfirmed = ::onConfirmed,
        onFailed = ::onFailed,
    )

    val uiState: StateFlow<MainUiState> =
        combine(state, sync.pending, settings.favorite) { s, pending, favorite ->
            s.copy(pending = pending, favorite = favorite)
        }.stateIn(viewModelScope, SharingStarted.Eagerly, MainUiState())

    private val _events = Channel<MainEvent>(Channel.BUFFERED)
    val events: Flow<MainEvent> = _events.receiveAsFlow()

    private var loadJob: Job? = null

    /** Načte stav z backendu. [userInitiated] = pull-to-refresh (zobrazí indikátor). */
    fun refresh(userInitiated: Boolean = false) {
        if (loadJob?.isActive == true) return
        loadJob = viewModelScope.launch {
            state.update {
                it.copy(
                    isLoading = it.sheet == null,
                    isRefreshing = userInitiated && it.sheet != null,
                    error = null,
                )
            }
            try {
                val sheet = repository.loadState()
                val favorite = settings.favorite.first()
                state.update { s ->
                    val current = s.currentPerson?.takeIf { it in sheet.people }
                        ?: initialPerson(sheet.people, favorite)
                    s.copy(
                        isLoading = false,
                        isRefreshing = false,
                        error = null,
                        sheet = sheet,
                        currentPerson = current,
                        orders = sheet.people.associateWith { person -> orderFor(sheet, person) },
                    )
                }
            } catch (e: BufetException) {
                val hasData = state.value.sheet != null
                state.update {
                    it.copy(isLoading = false, isRefreshing = false, error = if (hasData) null else e.error)
                }
                if (hasData) _events.send(MainEvent.ShowError(e.error.message) { refresh(userInitiated = true) })
            }
        }
    }

    /** Uživatel přešel na osobu – přepočítá se jen její pořadí položek. */
    fun onPersonShown(person: String) {
        state.update { s ->
            val sheet = s.sheet ?: return@update s
            if (person !in sheet.people) return@update s
            s.copy(currentPerson = person, orders = s.orders + (person to orderFor(sheet, person)))
        }
    }

    fun toggleFavorite(person: String) {
        viewModelScope.launch {
            settings.setFavorite(if (uiState.value.favorite == person) null else person)
        }
    }

    /** Přičte / odečte [delta] kusů. Výsledek nikdy neklesne pod 0. */
    fun change(item: Item, person: String, delta: Int) {
        val sheet = state.value.sheet ?: return
        val key = CellKey(sheet.sheetName, item.row, item.name, person)
        val current = item.countFor(person) + (sync.pending.value[key] ?: 0)
        val effective = if (current + delta < 0) -current else delta
        if (effective != 0) sync.add(key, effective)
    }

    /** Odešle čekající změny hned (při odchodu z aplikace). */
    fun flushPending() = sync.flushAll()

    private fun orderFor(sheet: SheetState, person: String): List<Int> {
        val pending = sync.pending.value
        return orderItems(sheet.items) { item ->
            item.countFor(person) + (pending[CellKey(sheet.sheetName, item.row, item.name, person)] ?: 0)
        }
    }

    private fun onConfirmed(key: CellKey, value: Int) {
        state.update { s ->
            val sheet = s.sheet ?: return@update s
            if (sheet.sheetName != key.sheetName) return@update s
            s.copy(sheet = sheet.copy(items = sheet.items.map { item ->
                if (item.row == key.row && item.name == key.itemName) {
                    item.copy(counts = item.counts + (key.person to value))
                } else item
            }))
        }
    }

    private fun onFailed(key: CellKey, delta: Int, error: Throwable) {
        val text = (error as? BufetException)?.error?.message
            ?: (error.message ?: "Neznámá chyba")
        val sign = if (delta > 0) "+$delta" else "$delta"
        _events.trySend(
            MainEvent.ShowError("Nepodařilo se uložit $sign × ${key.itemName}: $text") {
                sync.add(key, delta)
            }
        )
    }

    companion object {
        val Factory = viewModelFactory {
            initializer {
                val app = this[APPLICATION_KEY] as BufetApp
                MainViewModel(app.container.repository, app.container.settings)
            }
        }
    }
}
