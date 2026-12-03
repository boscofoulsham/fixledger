> Dial still shows 21 when I set 21.5  ## Q
  ## B
Still the case on build 3 unfortunately. Full round below.  ## J
  ## B
**Still broken**  ## K
- [ ] 21.5 °C still rounds down  ## R:half-degree
- [ ] Offline: spinner forever on the dial  ## R:offline-spinner
- [ ] geofence away mode still sticks  ## R:geofence-away
- [ ] history "Today" label wrong after midnight  ## R:history-today
- [ ] humidity value jumping around  ## R:humidity-flicker
- [ ] hot water not on home screen  ## R:hotwater-home
- [ ] room names overlap temperature on iPhone  ## R:room-name-overlap
- [ ] App still crashes when the thermostat goes offline mid-change (seen once)  ## R:offline-crash
  ## B
**New**  ## K
- [ ] Boost can be cancelled now but cancelling turns the heating fully off  ## N:boost-cancel-off
- [ ] °F works but the schedule editor still shows °C  ## N:schedule-celsius
- [ ] Widget shows the temperature from 2 hours ago  ## N:widget-stale
- [ ] The cold start is faster but the splash screen flashes white in dark mode  ## N:splash-white
- [ ] Copying Monday to weekdays also overwrote Saturday  ## N:copy-saturday
- [ ] Haptics are fine now but the dial jumps 1 °C per tick, should be 0.5  ## N:dial-step
- [ ] Bring back the frost protection toggle, but put it under Installer settings  ## S:frost-installer>no-frost-toggle
- [ ] window notification: only once now, but it comes 20 min late  ## N:window-late
- [ ] Make the dial bigger on the iPad  ## N:dial-ipad-bigger
- [ ] Turn off the "window open" notification at night  ## N:window-quiet-night
  ## B
**Done, thanks**  ## K
- [x] chart says kWh now  ## C
- [x] outdoor temp refreshes  ## C
- [x] iPad layout is proper now  ## C
- [x] dark mode 🎉  ## C
  ## B
**Other**  ## K
- [ ] The setpoint line is there but it's the same colour as the actual temperature  ## N:setpoint-colour
- [ ] The CSV still has Ostrand dates (12/05)  ## R:csv-us-dates
- [ ] weekly email still comes twice  ## R:weekly-email-twice
- [ ] Can I get a notification when the boiler reports a fault code?  ## N:fault-notify
- [ ] Rename zones please, "Zone 2" means nothing to residents  ## R:rename-zones
- [ ] scrap the boiler on/off time idea, the boiler API doesn't expose it  ## W:boiler-time
- [ ] the shared user still can't see the schedule  ## R:share-schedule
- [ ] Lock the schedule editor with a PIN for shared users  ## N:schedule-pin
  ## B
@sam-builds shout if you need logs  ## J
