package androidx.hilt.navigation.compose

import androidx.compose.runtime.Composable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewmodel.CreationExtras
import androidx.lifecycle.viewmodel.compose.viewModel
import com.restopos.windows.Injector
import kotlin.reflect.KClass

@PublishedApi internal object Factory : ViewModelProvider.Factory {
    override fun <T : ViewModel> create(modelClass: KClass<T>, extras: CreationExtras): T = Injector.main.make(modelClass.java)
}

@Composable
inline fun <reified VM : ViewModel> hiltViewModel(): VM = viewModel(factory = Factory)
