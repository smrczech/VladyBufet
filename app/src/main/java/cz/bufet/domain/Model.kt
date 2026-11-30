package cz.bufet.domain

/** Položka zboží z aktivního listu. [row] je číslo řádku v tabulce (od 1). */
data class Item(
    val row: Int,
    val name: String,
    val price: Double,
    val counts: Map<String, Int>,
) {
    /** „Výběr z kasičky / platba za cokoliv“ – cena 1 Kč, počet = částka v Kč. */
    val isPiggyBank: Boolean get() = price == 1.0

    fun countFor(person: String): Int = counts[person] ?: 0
}

/** Stav aktivního listu tabulky. */
data class SheetState(
    val sheetName: String,
    val people: List<String>,
    val items: List<Item>,
) {
    val isEmpty: Boolean get() = people.isEmpty() || items.isEmpty()
}

/** Jednoznačná buňka tabulky, do které se zapisuje změna. */
data class CellKey(
    val sheetName: String,
    val row: Int,
    val itemName: String,
    val person: String,
)

/** Adresa backendu (Apps Script Web App) a sdílený token. */
data class BackendConfig(val url: String, val token: String)
