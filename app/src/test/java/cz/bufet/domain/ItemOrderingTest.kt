package cz.bufet.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ItemOrderingTest {

    private fun item(row: Int, price: Double, vararg counts: Pair<String, Int>) =
        Item(row = row, name = "Položka $row", price = price, counts = counts.toMap())

    private val items = listOf(
        item(2, 20.0, "Kuba" to 16, "Tom" to 1),
        item(3, 35.0),
        item(4, 15.0, "Kuba" to 2),
        item(5, 25.0, "Kuba" to 16),
        item(6, 10.0),
        item(7, 1.0, "Kuba" to 150),
    )

    @Test
    fun `nejdřív vyplněné položky sestupně podle počtu, pak ostatní v pořadí tabulky`() {
        val order = orderItems(items) { it.countFor("Kuba") }
        assertEquals(listOf(7, 2, 5, 4, 3, 6), order)
    }

    @Test
    fun `při shodném počtu zůstane pořadí z tabulky`() {
        val order = orderItems(items) { it.countFor("Kuba") }
        assertEquals(listOf(2, 5), order.filter { it == 2 || it == 5 })
    }

    @Test
    fun `osoba bez záznamů má pořadí tabulky`() {
        assertEquals(listOf(2, 3, 4, 5, 6, 7), orderItems(items) { it.countFor("Nikdo") })
    }

    @Test
    fun `řazení bere počet z předané funkce včetně neodeslaných změn`() {
        val pending = mapOf(3 to 20)
        val order = orderItems(items) { it.countFor("Tom") + (pending[it.row] ?: 0) }
        assertEquals(listOf(3, 2, 4, 5, 6, 7), order)
    }

    @Test
    fun `applyOrder seřadí položky a nové řádky přidá na konec`() {
        val result = applyOrder(items, listOf(5, 2))
        assertEquals(listOf(5, 2, 3, 4, 6, 7), result.map { it.row })
        assertEquals(items, applyOrder(items, null))
        assertEquals(listOf(3, 2, 4, 5, 6, 7), applyOrder(items, listOf(99, 3)).map { it.row })
    }

    @Test
    fun `celková částka je součet cena krát počet`() {
        assertEquals(20.0 * 16 + 15.0 * 2 + 25.0 * 16 + 150.0, totalPrice(items) { it.countFor("Kuba") }, 0.001)
        assertEquals(0.0, totalPrice(items) { it.countFor("Nikdo") }, 0.001)
    }

    @Test
    fun `po startu se zobrazí oblíbená osoba, jinak první`() {
        val people = listOf("PeťaPie", "Kuba", "Staňa")
        assertEquals("Kuba", initialPerson(people, "Kuba"))
        assertEquals("PeťaPie", initialPerson(people, null))
        assertEquals("PeťaPie", initialPerson(people, "Odešel"))
        assertNull(initialPerson(emptyList(), "Kuba"))
    }

    @Test
    fun `formátování částek v Kč`() {
        assertEquals("320 Kč", formatKc(320.0))
        assertEquals("0 Kč", formatKc(0.0))
        assertEquals("12,50 Kč", formatKc(12.5))
        assertEquals("1 250 Kč", formatKc(1250.0))
    }
}
