package cz.bufet.ui.main

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import cz.bufet.domain.BufetError
import cz.bufet.domain.Item
import cz.bufet.domain.formatKc
import cz.bufet.domain.message
import cz.bufet.ui.StarBorderIcon
import cz.bufet.ui.theme.FavoriteStar
import kotlinx.coroutines.launch

/** Kolikrát se seznam osob „zopakuje“ v pageru, aby šlo listovat dokola i swipem. */
private const val PAGER_LOOPS = 1000

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(viewModel: MainViewModel, onOpenSettings: () -> Unit) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHost = remember { SnackbarHostState() }
    var amountDialog by remember { mutableStateOf<Pair<Item, String>?>(null) }

    // Data se obnoví při startu i při každém návratu do aplikace.
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose { viewModel.flushPending() }
    }

    LaunchedEffect(Unit) {
        viewModel.events.collect { event ->
            when (event) {
                is MainEvent.ShowError -> {
                    val result = snackbarHost.showSnackbar(
                        message = event.message,
                        actionLabel = if (event.retry != null) "Zkusit znovu" else null,
                        withDismissAction = event.retry == null,
                        duration = SnackbarDuration.Long,
                    )
                    if (result == SnackbarResult.ActionPerformed) event.retry?.invoke()
                }
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("VladyBufet") },
                actions = {
                    IconButton(onClick = onOpenSettings) {
                        Icon(Icons.Filled.Settings, contentDescription = "Nastavení")
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHost) },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            val sheet = state.sheet
            when {
                sheet == null && state.error != null -> ErrorContent(
                    error = state.error!!,
                    onRetry = { viewModel.refresh() },
                    onOpenSettings = onOpenSettings,
                )

                sheet == null -> LoadingContent()

                else -> PullToRefreshBox(
                    isRefreshing = state.isRefreshing,
                    onRefresh = { viewModel.refresh(userInitiated = true) },
                    modifier = Modifier.fillMaxSize(),
                ) {
                    if (sheet.isEmpty) {
                        MessageContent(
                            title = "List „${sheet.sheetName}“ je prázdný",
                            text = "V listu nejsou žádné osoby nebo položky. Stáhni dolů pro obnovení.",
                        )
                    } else {
                        PeoplePager(
                            state = state,
                            onPersonShown = viewModel::onPersonShown,
                            onToggleFavorite = viewModel::toggleFavorite,
                            onChange = viewModel::change,
                            onAmountRequest = { item, person -> amountDialog = item to person },
                        )
                    }
                }
            }
        }
    }

    amountDialog?.let { (item, person) ->
        AmountDialog(
            item = item,
            current = state.count(item, person),
            onDismiss = { amountDialog = null },
            onConfirm = { delta ->
                amountDialog = null
                viewModel.change(item, person, delta)
            },
        )
    }
}

@Composable
private fun PeoplePager(
    state: MainUiState,
    onPersonShown: (String) -> Unit,
    onToggleFavorite: (String) -> Unit,
    onChange: (Item, String, Int) -> Unit,
    onAmountRequest: (Item, String) -> Unit,
) {
    val people = state.sheet?.people.orEmpty()
    // Při změně seznamu osob (jiný měsíc) se pager vytvoří znovu.
    key(people) {
        val size = people.size
        val loops = if (size > 1) PAGER_LOOPS else 1
        val start = people.indexOf(state.currentPerson).coerceAtLeast(0)
        val pagerState = rememberPagerState(initialPage = (loops / 2) * size + start) { size * loops }
        val scope = rememberCoroutineScope()

        LaunchedEffect(pagerState) {
            snapshotFlow { pagerState.settledPage }.collect { onPersonShown(people[it % size]) }
        }

        HorizontalPager(state = pagerState, modifier = Modifier.fillMaxSize()) { page ->
            val person = people[page % size]
            PersonPage(
                person = person,
                state = state,
                canSwitch = size > 1,
                onPrevious = { scope.launch { pagerState.animateScrollToPage(pagerState.currentPage - 1) } },
                onNext = { scope.launch { pagerState.animateScrollToPage(pagerState.currentPage + 1) } },
                onToggleFavorite = { onToggleFavorite(person) },
                onChange = { item, delta -> onChange(item, person, delta) },
                onAmountRequest = { item -> onAmountRequest(item, person) },
            )
        }
    }
}

@Composable
private fun PersonPage(
    person: String,
    state: MainUiState,
    canSwitch: Boolean,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onToggleFavorite: () -> Unit,
    onChange: (Item, Int) -> Unit,
    onAmountRequest: (Item) -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        PersonHeader(
            person = person,
            isFavorite = state.favorite == person,
            total = state.totalFor(person),
            sheetName = state.sheet?.sheetName.orEmpty(),
            canSwitch = canSwitch,
            onPrevious = onPrevious,
            onNext = onNext,
            onToggleFavorite = onToggleFavorite,
        )
        HorizontalDivider()
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(state.itemsFor(person), key = { it.row }) { item ->
                ItemRow(
                    item = item,
                    count = state.count(item, person),
                    onChange = { delta -> onChange(item, delta) },
                    onAmountRequest = { onAmountRequest(item) },
                )
            }
        }
    }
}

@Composable
private fun PersonHeader(
    person: String,
    isFavorite: Boolean,
    total: Double,
    sheetName: String,
    canSwitch: Boolean,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onToggleFavorite: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onPrevious, enabled = canSwitch) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, contentDescription = "Předchozí osoba")
            }
            Row(
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = person,
                    style = MaterialTheme.typography.headlineMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                IconButton(onClick = onToggleFavorite) {
                    if (isFavorite) {
                        Icon(Icons.Filled.Star, contentDescription = "Zrušit oblíbenou osobu", tint = FavoriteStar)
                    } else {
                        Icon(
                            StarBorderIcon,
                            contentDescription = "Nastavit jako oblíbenou osobu",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            IconButton(onClick = onNext, enabled = canSwitch) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = "Další osoba")
            }
        }
        Text(
            text = "Celkem tento měsíc: ${formatKc(total)}",
            style = MaterialTheme.typography.titleMedium,
        )
        Text(
            text = "list: $sheetName",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ItemRow(
    item: Item,
    count: Int,
    onChange: (Int) -> Unit,
    onAmountRequest: () -> Unit,
) {
    val view = LocalView.current
    fun click(delta: Int) {
        view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        onChange(delta)
    }

    ElevatedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.Top) {
                Text(
                    text = item.name,
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.weight(1f).padding(end = 12.dp),
                )
                Text(
                    text = formatKc(item.price),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (item.isPiggyBank) {
                    Text(
                        text = "Podrž číslo pro zadání částky",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                }
                FilledTonalIconButton(onClick = { click(-1) }, enabled = count > 0) {
                    Text("−", style = MaterialTheme.typography.titleLarge)
                }
                val countModifier = Modifier
                    .widthIn(min = 64.dp)
                    .padding(horizontal = 4.dp)
                Text(
                    text = count.toString(),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = if (count > 0) FontWeight.Bold else FontWeight.Normal,
                    color = if (count > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = if (item.isPiggyBank) {
                        countModifier.combinedClickable(
                            onClick = {},
                            onLongClick = {
                                view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                                onAmountRequest()
                            },
                            onLongClickLabel = "Zadat částku",
                        )
                    } else countModifier,
                )
                FilledIconButton(onClick = { click(1) }) {
                    Text("+", style = MaterialTheme.typography.titleLarge)
                }
            }
        }
    }
}

@Composable
private fun AmountDialog(
    item: Item,
    current: Int,
    onDismiss: () -> Unit,
    onConfirm: (Int) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    val amount = text.toIntOrNull()?.takeIf { it > 0 }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Zadat částku") },
        text = {
            Column {
                Text(item.name, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Aktuálně: ${formatKc(current.toDouble())}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = text,
                    onValueChange = { value -> text = value.filter(Char::isDigit).take(6) },
                    label = { Text("Částka v Kč") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.focusRequester(focus),
                )
            }
        },
        confirmButton = {
            Row {
                TextButton(
                    onClick = { amount?.let { onConfirm(-minOf(it, current)) } },
                    enabled = amount != null && current > 0,
                ) { Text("Odečíst") }
                TextButton(
                    onClick = { amount?.let { onConfirm(it) } },
                    enabled = amount != null,
                ) { Text("Přičíst") }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Zrušit") }
        },
    )
}

@Composable
private fun LoadingContent() {
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        CircularProgressIndicator()
        Spacer(Modifier.height(16.dp))
        Text("Načítám tabulku…", color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun MessageContent(title: String, text: String, actions: @Composable () -> Unit = {}) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(title, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
        Spacer(Modifier.height(8.dp))
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(24.dp))
        actions()
    }
}

@Composable
private fun ErrorContent(error: BufetError, onRetry: () -> Unit, onOpenSettings: () -> Unit) {
    val title = when (error) {
        BufetError.NoConnection -> "Žádné připojení"
        is BufetError.InvalidConfig -> "Neplatná konfigurace"
        is BufetError.Server -> "Chyba serveru"
    }
    MessageContent(title = title, text = error.message) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (error is BufetError.InvalidConfig) {
                Button(onClick = onOpenSettings) { Text("Otevřít nastavení") }
                OutlinedButton(onClick = onRetry) { Text("Zkusit znovu") }
            } else {
                Button(onClick = onRetry) { Text("Zkusit znovu") }
            }
        }
    }
}
