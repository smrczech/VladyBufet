package cz.bufet.domain

/** Chyby, které aplikace rozlišuje v UI. */
sealed interface BufetError {
    /** Bez připojení k internetu nebo server neodpovídá. */
    data object NoConnection : BufetError

    /** Chybí / špatná URL nebo token, backend není nasazený pro „Kdokoli“ apod. */
    data class InvalidConfig(val detail: String) : BufetError

    /** Backend vrátil chybu (např. tabulka se mezitím změnila). */
    data class Server(val code: String, val detail: String) : BufetError
}

class BufetException(val error: BufetError, cause: Throwable? = null) :
    Exception(error.toString(), cause)

/** Text chyby pro uživatele. */
val BufetError.message: String
    get() = when (this) {
        BufetError.NoConnection -> "Žádné připojení – zkontroluj internet."
        is BufetError.InvalidConfig -> "Neplatná konfigurace: $detail"
        is BufetError.Server -> detail.ifBlank { "Chyba serveru ($code)." }
    }
