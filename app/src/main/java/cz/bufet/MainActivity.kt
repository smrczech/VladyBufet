package cz.bufet

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewmodel.compose.viewModel
import cz.bufet.ui.main.MainScreen
import cz.bufet.ui.main.MainViewModel
import cz.bufet.ui.settings.SettingsScreen
import cz.bufet.ui.settings.SettingsViewModel
import cz.bufet.ui.theme.BufetTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            BufetTheme { BufetRoot() }
        }
    }
}

@Composable
private fun BufetRoot() {
    var showSettings by rememberSaveable { mutableStateOf(false) }
    val mainViewModel: MainViewModel = viewModel(factory = MainViewModel.Factory)

    if (showSettings) {
        BackHandler { showSettings = false }
        // Po návratu z nastavení se MainScreen znovu zobrazí a data se načtou s novou konfigurací.
        SettingsScreen(
            viewModel = viewModel(factory = SettingsViewModel.Factory),
            onBack = { showSettings = false },
        )
    } else {
        MainScreen(viewModel = mainViewModel, onOpenSettings = { showSettings = true })
    }
}
