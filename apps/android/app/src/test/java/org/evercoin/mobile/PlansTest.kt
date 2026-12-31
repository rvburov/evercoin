package org.evercoin.mobile

import org.junit.Assert.*
import org.junit.Test

// «Запланировано», как apps/web/src/plans.ts и scheduleAt в packages/domain
class PlansTest {
    private val items = listOf(Item("a", Kind.account), Item("usd", Kind.account, currency = "USD"),
        Item("e", Kind.expense), Item("i", Kind.income))

    @Test fun datesTotalsAndScheduleLikeTheWeb() {
        val rent = Plan("p1", "a", "e", 3_000_000, repeat = Schedule("month", 1, anchor = "2027-01-10"), date = "2027-01-10")
        val salary = Plan("p2", "i", "a", 10_000_000, repeat = Schedule("week", 2, listOf(5)), date = "2027-01-01")
        val trip = Plan("p3", "usd", "e", 10_000, date = "2027-01-20", op = "p3")
        val note = Plan("p4", "a", "e", 0, mode = "reminder", before = 3, repeat = Schedule("month", 1, anchor = "2027-01-05"), date = "2027-01-05")
        // Дата раньше отрезка: в январе только 10-е; повтор каждые 2 недели — 1, 15 и 29 января
        assertEquals(listOf("2027-01-10"), datesOf(rent, "2027-01-01", "2027-01-31"))
        assertEquals(listOf("2027-01-01", "2027-01-15", "2027-01-29"), datesOf(salary, "2027-01-01", "2027-01-31"))
        assertEquals(listOf("2027-01-15", "2027-01-29"), datesOf(salary, "2027-01-02", "2027-01-31"))
        assertEquals(emptyList<String>(), datesOf(trip, "2027-02-01", "2027-02-28"))
        // До конца повтора, не дальше
        assertEquals(listOf("2027-01-10", "2027-02-10"), datesOf(rent.copy(repeat = rent.repeat!!.copy(until = "2027-03-01")), "2027-01-01", "2027-06-30"))
        // Итоги января: доход 3 раза, аренда раз, поездка в долларах по последнему курсу, напоминание не считается
        val book = Book(items, emptyList(), rates = listOf(Rate("2026-12-31", mapOf("RUB" to 100.0, "USD" to 1.0))),
            planned = listOf(rent, salary, trip, note))
        assertEquals(30_000_000L to 4_000_000L, plannedTotals(book, "2027-01-01", "2027-01-31"))
        // Ближайшие сверху
        assertEquals(listOf("p2", "p1", "p3"), planRows(book.planned, "operation").map { it.id })
        assertEquals(listOf("p4"), planRows(book.planned, "reminder").map { it.id })
        // Напоминание приходит за 3 дня
        assertEquals("2027-01-02", note.remindDate)
        assertTrue(note.isDue("2027-01-02"))
        assertFalse(note.isDue("2027-01-01"))
        assertFalse(rent.isDue("2027-01-10"))
        assertEquals("future", trip.target)
        assertEquals("repeat", rent.target)

        // Новая ближайшая дата: число месяца и день недели — от нее; совпала с расписанием — прежнее число
        assertEquals("2026-12-31", scheduleAt(Schedule("month", 1, anchor = "2026-12-31"), "2027-01-31").anchor)
        assertEquals("2027-02-28", scheduleAt(Schedule("month", 1, anchor = "2026-12-15"), "2027-02-28").anchor)
        assertEquals("2026-12-31", scheduleAt(Schedule("month", 1, anchor = "2026-12-31"), "2027-02-28").anchor)
        assertEquals(listOf(1, 3), scheduleAt(Schedule("week", 1, listOf(1, 3)), "2027-01-06").days)
        assertEquals(listOf(4), scheduleAt(Schedule("week", 1, listOf(1, 3)), "2027-01-07").days)
        assertNull(scheduleAt(Schedule("day", 1, anchor = "2027-01-01"), "2027-01-07").anchor)
        // Ближайшая дата нового расписания: у месяца — его число, у недели — ближайший ее день, не раньше сегодня
        assertEquals("2027-01-10", planDate(Schedule("month", 1, anchor = "2027-01-10"), "2027-01-05", "2027-01-05"))
        assertEquals("2027-02-03", planDate(Schedule("month", 1, anchor = "2026-11-03"), "2027-01-05", "2027-01-05"))
        assertEquals("2027-01-08", planDate(Schedule("week", 1, listOf(5)), "2027-01-05", "2027-01-05"))
        assertEquals("2027-01-20", planDate(Schedule("day", 1), "2027-01-20", "2027-01-05"))
    }
}
