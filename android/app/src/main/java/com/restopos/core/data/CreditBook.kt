package com.restopos.core.data

import com.restopos.core.database.HeldNote
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

// A customer with credit to spend: their notes, the one that ends first before the others.
data class CreditHolder(val customerId: String, val name: String?, val phone: String?, val notes: List<HeldNote>) {
    val credit: Long = notes.sumOf { it.balance }
    val ends: String? get() = notes.firstNotNullOfOrNull { it.valid_to }
}

// The till's list of who has credit, worked out from the notes: no database here, so it is tested as it is.
object CreditBook {
    // days before its end that a note is "ending soon", as in the back office (web/lib/credit-notes.ts)
    const val SOON = 30L
    private val DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)

    fun holders(rows: List<HeldNote>): List<CreditHolder> = rows.groupBy { it.customer_id }
        .map { (id, of) -> CreditHolder(id, of[0].name, of[0].phone, of.sortedWith(compareBy<HeldNote, String?>(nullsLast()) { it.valid_to }.thenBy { it.created_at })) }
        .sortedWith(compareByDescending<CreditHolder> { it.credit }.thenBy { it.name?.lowercase() ?: "" })

    // By name, by phone (3 figures or more, however it was written down) or by part of a note's number.
    fun find(all: List<CreditHolder>, typed: String): List<CreditHolder> {
        val text = typed.trim().lowercase()
        if (text.isEmpty()) return all
        val digits = text.takeIf { t -> t.all { it.isDigit() || it in " +-()" } }?.filter { it.isDigit() }.orEmpty()
        return all.filter { h ->
            h.name?.lowercase()?.contains(text) == true ||
                (digits.length >= 3 && h.phone?.filter { it.isDigit() }?.contains(digits) == true) ||
                (text.length >= 3 && h.notes.any { text in it.number.lowercase() })
        }
    }

    fun endsSoon(validTo: String?, today: LocalDate = LocalDate.now()): Boolean = daysLeft(validTo, today)?.let { it in 0..SOON } == true
    fun expired(validTo: String?, today: LocalDate = LocalDate.now()): Boolean = (daysLeft(validTo, today) ?: 0) < 0
    private fun daysLeft(validTo: String?, today: LocalDate): Long? = validTo?.let { runCatching { ChronoUnit.DAYS.between(today, LocalDate.parse(it)) }.getOrNull() }

    fun day(ymd: String): String = runCatching { LocalDate.parse(ymd).format(DAY) }.getOrDefault(ymd)

    // "Does not expire", "Valid to 3 Feb 2027", and how long that is when it is near
    fun lastDay(validTo: String?, today: LocalDate = LocalDate.now()): String {
        if (validTo == null) return "Does not expire"
        val days = daysLeft(validTo, today)
        return when {
            days == null -> "Valid to $validTo"
            days < 0 -> "Expired on ${day(validTo)}"
            days == 0L -> "Today is its last day"
            days == 1L -> "Valid to tomorrow"
            days <= SOON -> "Valid to ${day(validTo)} · $days days left"
            else -> "Valid to ${day(validTo)}"
        }
    }
}
