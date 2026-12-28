package com.restopos.windows

import org.junit.Test

class FirstLookTest {
    private fun Hand.open(who: String, pin: String) {
        tap("Clock in/out"); tap(who); shot("pin"); keys(pin); until("is clocked in"); shot("asked")
        tap("Open the day"); keys("1500"); shot("drawer"); tap("Open the day"); wait(1500); shot("in"); println(all())
    }
    @Test fun restaurant() { val c = Demo.till("rest", restaurant = true); Hand.at(c, "restaurant") { open("Aisha", "4821") } }
    @Test fun shop() { val c = Demo.till("shop", restaurant = false); Hand.at(c, "shop") { open("Aisha", "4821") } }
}
