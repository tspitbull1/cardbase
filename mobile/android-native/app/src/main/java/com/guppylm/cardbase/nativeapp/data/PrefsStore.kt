package com.guppylm.cardbase.nativeapp.data

import android.content.Context
import android.content.SharedPreferences

class PrefsStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("guppycard_native_prefs", Context.MODE_PRIVATE)

    fun getDataMode(): DataMode {
        return when (prefs.getString("data_mode", DataMode.ONLINE.name)) {
            DataMode.OFFLINE_SQLITE.name -> DataMode.OFFLINE_SQLITE
            else -> DataMode.ONLINE
        }
    }

    fun setDataMode(mode: DataMode) {
        prefs.edit().putString("data_mode", mode.name).apply()
    }

    fun getFilter(widgetId: Int? = null): FilterConfig {
        val prefix = if (widgetId != null && hasWidgetFilter(widgetId)) "w_${widgetId}_" else "global_"
        return FilterConfig(
            element = prefs.getString("${prefix}element", "") ?: "",
            supertype = prefs.getString("${prefix}supertype", "") ?: "",
            rarity = prefs.getString("${prefix}rarity", "") ?: "",
            searchQuery = prefs.getString("${prefix}search", "") ?: "",
            onlyFavorites = prefs.getBoolean("${prefix}only_fav", false),
            switchIntervalSec = prefs.getInt("${prefix}interval_sec", 900),
            showOverlay = prefs.getBoolean("${prefix}show_overlay", true),
            syncWallpaperWithWidget = prefs.getBoolean("sync_wallpaper", true)
        )
    }

    fun saveFilter(config: FilterConfig, widgetId: Int? = null) {
        val prefix = if (widgetId != null) "w_${widgetId}_" else "global_"
        prefs.edit()
            .putBoolean("${prefix}configured", true)
            .putString("${prefix}element", config.element)
            .putString("${prefix}supertype", config.supertype)
            .putString("${prefix}rarity", config.rarity)
            .putString("${prefix}search", config.searchQuery)
            .putBoolean("${prefix}only_fav", config.onlyFavorites)
            .putInt("${prefix}interval_sec", config.switchIntervalSec)
            .putBoolean("${prefix}show_overlay", config.showOverlay)
            .putBoolean("sync_wallpaper", config.syncWallpaperWithWidget)
            .apply()
    }

    fun hasWidgetFilter(widgetId: Int): Boolean = prefs.getBoolean("w_${widgetId}_configured", false)

    fun clearWidgetFilter(widgetId: Int) {
        val prefix = "w_${widgetId}_"
        prefs.edit()
            .remove("${prefix}configured")
            .remove("${prefix}element")
            .remove("${prefix}supertype")
            .remove("${prefix}rarity")
            .remove("${prefix}search")
            .remove("${prefix}only_fav")
            .remove("${prefix}interval_sec")
            .remove("${prefix}show_overlay")
            .remove("widget_card_$widgetId")
            .apply()
    }

    fun getWidgetCardId(widgetId: Int): String? = prefs.getString("widget_card_$widgetId", null)

    fun setWidgetCardId(widgetId: Int, cardId: String) {
        prefs.edit()
            .putString("widget_card_$widgetId", cardId)
            .putString("last_shared_card_id", cardId)
            .apply()
    }

    fun getLastSharedCardId(): String? = prefs.getString("last_shared_card_id", null)

    fun setLastSharedCardId(cardId: String) {
        prefs.edit().putString("last_shared_card_id", cardId).apply()
    }

    fun getFavorites(): Set<String> {
        return prefs.getStringSet("favorites_set", emptySet())?.toSet() ?: emptySet()
    }

    fun toggleFavorite(cardId: String): Boolean {
        val current = getFavorites().toMutableSet()
        val nowFav = if (current.contains(cardId)) {
            current.remove(cardId)
            false
        } else {
            current.add(cardId)
            true
        }
        prefs.edit().putStringSet("favorites_set", current).apply()
        return nowFav
    }

    fun isFavorite(cardId: String): Boolean = getFavorites().contains(cardId)
}
