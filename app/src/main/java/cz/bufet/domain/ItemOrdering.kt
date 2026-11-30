package cz.bufet.domain

import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToLong

/**
 * Pořadí položek pro osobu: nejdřív položky s počtem > 0 seřazené sestupně podle
 * počtu (při shodě v pořadí tabulky), pak ostatní v pořadí tabulky.
 * Vrací čísla řádků.
 */
fun orderItems(items: List<Item>, count: (Item) -> Int): List<Int> {
    val (used, unused) = items.partition { count(it) > 0 }
    // sortedByDescending je stabilní → při shodě počtu zůstane pořadí z tabulky.
    return used.sortedByDescending(count).map { it.row } + unused.map { it.row }
}

/** Seřadí položky podle uloženého pořadí řádků; položky mimo pořadí přidá na konec. */
fun applyOrder(items: List<Item>, order: List<Int>?): List<Item> {
    if (order.isNullOrEmpty()) return items
    val byRow = items.associateBy { it.row }
    val ordered = order.mapNotNull { byRow[it] }
    val rest = items.filter { it.row !in order }
    return ordered + rest
}

/** Σ cena × počet. */
fun totalPrice(items: List<Item>, count: (Item) -> Int): Double =
    items.sumOf { it.price * count(it) }

/** Osoba zobrazená po startu: oblíbená, pokud v listu je, jinak první. */
fun initialPerson(people: List<String>, favorite: String?): String? =
    favorite?.takeIf { it in people } ?: people.firstOrNull()

private val czech = Locale.forLanguageTag("cs-CZ")

/** 320.0 → „320 Kč“, 1250.0 → „1 250 Kč“, 12.5 → „12,50 Kč“. */
fun formatKc(value: Double): String {
    val cents = (value * 100).roundToLong()
    val format = NumberFormat.getNumberInstance(czech).apply {
        val fraction = if (cents % 100 == 0L) 0 else 2
        minimumFractionDigits = fraction
        maximumFractionDigits = fraction
    }
    return format.format(cents / 100.0) + " Kč"
}
