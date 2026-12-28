package androidx.datastore.preferences

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import java.io.File
import kotlin.properties.ReadOnlyProperty

// One small file for each name, as on Android (and read as it writes them, so a tablet's backup fills a computer).
fun preferencesDataStore(name: String): ReadOnlyProperty<Context, DataStore<Preferences>> {
    val held = HashMap<Context, DataStore<Preferences>>()
    return ReadOnlyProperty { context, _ ->
        synchronized(held) { held.getOrPut(context) { PreferenceDataStoreFactory.create { File(context.filesDir, "datastore/$name.preferences_pb") } } }
    }
}
