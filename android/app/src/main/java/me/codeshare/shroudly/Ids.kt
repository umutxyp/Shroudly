package me.codeshare.shroudly

import android.view.View

/*
 * An id of its own for a view made in code, for what points at it (a
 * RadioGroup, labelFor, "below that one"). It is the next free number, so
 * after Android ended the app and the screen is made again, another view may
 * have it. Android gives a view its saved state back by that number: a
 * RadioButton got a ScrollView's, and Settings closed as it opened
 * (ClassCastException in CompoundButton.onRestoreInstanceState, Play's
 * reports). So such a view keeps no state; the settings themselves are read
 * again as the screen is made.
 */
fun View.ownId() {
    id = View.generateViewId()
    isSaveEnabled = false
}
