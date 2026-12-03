Thanks for cutting build 1! I went through it on a Zpix 8 and an old iPad, notes below.  ## J
  ## B
### Blocking  ## K
- [ ] Schedule editor loses the Sunday slots after saving  ## N:sunday-slots
- [ ] Setting 21.5 °C rounds to 21 on the dial  ## N:half-degree
- [ ] App crashes when the thermostat goes offline during a change  ## N:offline-crash
- [ ] Boost button starts a 1 h boost even when I pick 30 min  ## N:boost-duration
- [ ] Away mode doesn't turn off when I come home (geofence)  ## N:geofence-away
  ## B
### Should fix  ## K
- [ ] Energy chart y-axis has no units  ## N:chart-units
- [ ] The history tab shows yesterday as "Today" until 1am  ## N:history-today
- [ ] Humidity reading flickers between two values  ## N:humidity-flicker
- [ ] Notifications for "window open detected" come in 3 times  ## N:window-notif-triple
- [ ] Hot water schedule isn't shown on the home screen  ## N:hotwater-home
- [ ] Temperature in °F option  ## N:fahrenheit
- [ ] Room names are cut off at 10 characters  ## N:room-names-cut
- [ ] Pull to refresh doesn't update the outdoor temperature  ## N:outdoor-refresh
- [ ] "Frost protection" toggle has no explanation  ## N:frost-explain
- [ ] iPad layout is just the phone layout stretched  ## N:ipad-layout
  ## B
### Nice to have  ## K
- [ ] Widget for the home screen with current temp  ## N:widget
- [ ] Holiday mode with a return date  ## N:holiday-mode
- [ ] Show the boiler's on/off time per day  ## N:boiler-time
- [ ] Haptic feedback when turning the dial  ## N:haptic-dial
- [ ] Share access with another household member  ## N:share-access
- [ ] Dark mode  ## N:dark-mode
- [ ] Export energy data as CSV  ## N:csv-export
- [x] Login with email link  ## C
- [ ] Let me rename the zones  ## N:rename-zones
- [ ] Weekly energy summary email  ## N:weekly-email
- [ ] Graph should show the set point line alongside the actual temperature  ## N:setpoint-line
  ## B
<details><summary>Crash log from the offline crash</summary>  ## J
  ## B
```  ## J
FATAL EXCEPTION: main  ## J
java.lang.NullPointerException: Attempt to invoke virtual method 'double Reading.getTemp()' on a null object reference  ## J
    at app.hearthstat.dial.DialView.onUpdate(DialView.kt:214)  ## J
```  ## J
</details>  ## J
  ## B
cc @sam-builds  ## J
