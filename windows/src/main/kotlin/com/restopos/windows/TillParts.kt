package com.restopos.windows

import android.content.Context
import androidx.room.Room
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import com.restopos.app.BuildConfig
import com.restopos.core.database.Migrations
import com.restopos.core.database.TillDatabase
import com.restopos.core.kitchen.KitchenDatabase
import com.restopos.core.network.ApiClient
import com.restopos.core.network.AuthClient
import com.restopos.core.network.MailClient
import com.restopos.core.sync.SessionStore
import kotlinx.coroutines.Dispatchers

// What the till's parts are made with (the Android till's AppModule).
object TillParts {
    fun of(context: Context): Injector = Injector(context).apply {
        tell(AuthClient::class.java) { AuthClient(context, BuildConfig.AUTH_URL) }
        tell(ApiClient::class.java) { ApiClient(BuildConfig.FUNCTION_URL, get<AuthClient>(), BuildConfig.VERSION_CODE) }
        tell(MailClient::class.java) { MailClient(BuildConfig.MAIL_URL.ifBlank { MailClient.LIVE }) }
        // No destructive fallback, as on Android: a version bump without its migration fails loudly.
        tell(TillDatabase::class.java) {
            Room.databaseBuilder<TillDatabase>(context.getDatabasePath("till.db").path)
                .setDriver(BundledSQLiteDriver()).setQueryCoroutineContext(Dispatchers.IO)
                .addMigrations(*Migrations.ALL.toTypedArray()).build()
        }
        tell(KitchenDatabase::class.java) {
            Room.databaseBuilder<KitchenDatabase>(context.getDatabasePath("kitchen.db").path)
                .setDriver(BundledSQLiteDriver()).setQueryCoroutineContext(Dispatchers.IO)
                .addMigrations(KitchenDatabase.V1_V2).build()
        }
        tell(SessionStore::class.java) { SessionStore(context) }
    }
}
