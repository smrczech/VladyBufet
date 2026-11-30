package cz.bufet.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

private val LightColors = lightColorScheme(
    primary = Color(0xFF6D4C41),
    secondary = Color(0xFF8D6E63),
    tertiary = Color(0xFFF9A825),
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFFD7B8AA),
    secondary = Color(0xFFBCAAA4),
    tertiary = Color(0xFFFFD54F),
)

/** Barva plné hvězdy (oblíbená osoba). */
val FavoriteStar = Color(0xFFF9A825)

@Composable
fun BufetTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val colors = when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val context = LocalContext.current
            if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        dark -> DarkColors
        else -> LightColors
    }
    MaterialTheme(colorScheme = colors, content = content)
}
