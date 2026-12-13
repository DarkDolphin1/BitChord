package com.music.bitchord.data.model

/**
 * Source of personalized recommendations on the Home feed.
 */
enum class RecommendationProvider(val id: String) {
    YOUTUBE("youtube"),
    LISTENBRAINZ("listenbrainz"),
    ;

    companion object {
        fun fromId(id: String?): RecommendationProvider =
            entries.firstOrNull { it.id.equals(id, ignoreCase = true) } ?: YOUTUBE
    }
}
