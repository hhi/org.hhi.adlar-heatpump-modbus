# Modbus TCP gateway setup voor Adlar Aurora II / Castra

*De app werkt met elke gateway die RS485 (Modbus RTU) naar Modbus TCP vertaalt — zoals de Elfin EW11A, USR-W610 of een Raspberry Pi met `mbusd`. Vereisten: TCP Server mode, poort `502`, half-duplex serieel op `9600 8N1`.*

Deze map bevat screenshots en aansluitbeelden voor de **Elfin EW11A** als voorbeeldgateway.

## Aansluiten

Schakel de warmtepomp spanningsloos voordat je de RS485-draden aansluit.

Gebruik de aansluitbeelden:

- [Elfin EW11 overzicht](<Elfin EW11 - Adlar Aurora 2/elfin-ew11a-485-rs485-naar-ethernet-wifi.jpg>)
- [USB 5V voeding rood/zwart](<Elfin EW11 - Adlar Aurora 2/usb2-5v-rood-zwart.pdf>)
- [Elfin EW11 aansluiting zijkant](<Elfin EW11 - Adlar Aurora 2/Elfin EW11 aansluiting zijkant.pdf>)

Algemene RS485-regel:

- RS485 `A/+` van de warmtepomp naar `A/+` op de EW11A (linker connector op afbeelding)
- RS485 `B/-` van de warmtepomp naar `B/-` op de EW11A (rechter connector op afbeelding)
- gebruik bij voorkeur een getwist aderpaar
- houd de RS485-kabel weg van 230V-bekabeling
- sluit `GND` alleen aan als de warmtepompdocumentatie of gateway dit voorschrijft

Als er geen Modbus-verbinding komt, controleer dan eerst of `A/B` niet omgewisseld moet worden. RS485-labels worden in de praktijk niet altijd consequent gebruikt.

## EW11A configuratie

Gebruik de screenshots als referentie:

- [Serial Port Settings](<Elfin EW11 - Adlar Aurora 2/EW11 - serial port settings - Aurora II series.png>)
- [Communication Settings](<Elfin EW11 - Adlar Aurora 2/EW11 - communication settngs - Aurora II series.png>)
- [System Settings](<Elfin EW11 - Adlar Aurora 2/EW11 - system settings - Aurora II series.png>)

## Wifi-verbinding

Voordat je de EW11 kunt configureren, moet je eerst verbinding maken met het Wifi-netwerk van de EW11:

1. Selecteer het Wifi-netwerk `EW11_xxxx` (waarbij `xxxx` afhankelijk is van de identificatie van jouw Elfin)
2. De EW11 is bereikbaar op het IP-adres `10.10.100.254`
3. Stel de Wifi-mode in op `AP+STA` zodat de EW11 onder een eigen lokaal IP-adres bereikbaar is
4. **Belangrijk:** Stel een statisch IP-adres in. Dit is nodig voor configuratie en voor gebruik door de Homey app.


### Aanbevolen instellingen voor Aurora I en II series 

| Onderdeel | Instelling |
|---|---|
| Serial baud rate | `9600` |
| Data bits | `8` |
| Stop bits | `1` |
| Parity | `None` |
| Flow control | `Half Duplex` |
| Serial protocol | `Modbus` |
| TCP mode | `TCP Server` |
| Local port | `502` |
| Route | `UART` |
| Web interface | enabled, port `80` |

Netwerk:

- geef de EW11A bij voorkeur een vast IP-adres of DHCP-reservering
- noteer dit IP-adres voor het koppelen in Homey
- gebruik in Homey poort `502`
- gebruik Modbus Unit ID `1`, tenzij de warmtepomp anders is ingesteld

## Koppelen in Homey

Vul bij het toevoegen van het apparaat in Homey in:

- IP-adres van de EW11A
- TCP-poort `502`
- Modbus Unit ID `1`

Bij verbindingsproblemen:

1. controleer voeding en netwerkbereikbaarheid van de EW11A;
2. controleer TCP Server / poort `502`;
3. controleer seriele instellingen: `9600`, `8N1`, parity `None`;
4. controleer Modbus Unit ID;
5. wissel RS485 `A/B` als alle instellingen kloppen maar er geen antwoord komt.

## Dashboards openen

Als de app draait, start Homey een lokale dashboardserver. De standaardpoort is `8090`; deze poort is instelbaar via de device setting `Dashboardpoort`.

Open vanaf een apparaat op hetzelfde lokale netwerk:

| URL | Doel |
|---|---|
| `http://<homey-ip>:8090/` | Live read-only dashboard met actuele warmtepompwaarden |
| `http://<homey-ip>:8090/interactive` | Interactief dashboard voor veelgebruikte bediening |
| `http://<homey-ip>:8090/expert` | Expertdashboard met Modbus-adressen, P/L-parameter-ID's en live lees-/schrijftools |
| `http://<homey-ip>:8090/live` | Alle waarden van het apparaat, gegroepeerd per categorie |
| `http://<homey-ip>:8090/changelog` | Wijzigingen per Modbus-register |
| `http://<homey-ip>:8090/grafieken` | Meetwaarden van de laatste 31 dagen met zoomen, totalen per periode en per dag, en opslaan als CSV |
| `http://<homey-ip>:8090/heating-curve` | Editor voor de DIY-stooklijn |
| `http://<homey-ip>:8090/processchema` | Processchema met actuele waarden |

Vervang `<homey-ip>` door het IP-adres van je Homey Pro.
Als je de dashboardpoort hebt aangepast, vervang `8090` door de ingestelde poort.

### De balk boven elke pagina

Elke pagina heeft rechtsboven dezelfde balk:

- **Dark**, **Light** of **Auto**. Auto volgt de stand van je apparaat. Je browser onthoudt de keuze.
- De verbinding met de warmtepomp: verbonden, hapert of niet verbonden. **Homey niet bereikbaar** betekent dat de app zelf niet antwoordt.
- **Bijgewerkt**: de tijd van de laatste meting. Is die ouder dan een minuut, dan staat er **Verouderd**.
- De versie van de app.

Op een smal scherm staan alleen de pictogrammen van Dark, Light en Auto in de balk.

### Grafieken

De pagina `/grafieken` toont wat de app zelf heeft opgenomen, met een punt per 5 minuten.

- De opname begint bij de installatie van versie 3.21.0. Oudere waarden uit Homey Insights staan er niet in.
- Sleep over de grafiek om in te zoomen. Met **Terug** ga je stap voor stap naar de vorige periode.
- Klik of tik in de grafiek om moment A vast te leggen, en daarna moment B. Onder de grafiek staan de meetwaarden en instellingen van beide momenten naast elkaar.
- De knoppen boven de grafiek zijn gewijzigde instellingen. Kies er een om de periode ervoor en erna te vergelijken: even lange periodes van hooguit 3 dagen.
- De lijst **Gewijzigde instellingen** noemt de oude en nieuwe waarde en wie de wijziging deed. De app volgt de 57 instellingen die zij regelmatig leest; de overige P-waarden staan niet in de lijst.
- De tijd in de lijst is het moment waarop de app de wijziging zag. Een wijziging op het bedieningspaneel verschijnt binnen ongeveer 5 minuten, een wijziging terwijl de app uit stond zodra er weer verbinding is.
- Automatische aanpassingen van de ingestelde temperatuur zijn eerst verborgen; met een vinkje maak je ze zichtbaar.
- **Huidige instellingen** toont elke instelling die de app volgt, met de waarde, de naam van de fabrikant, het adres, het toegestane bereik als dat bekend is, en de laatste wijziging. Klik op een instelling om haar verloop onder de grafieken te zien, hooguit vier tegelijk. Wijzigen doe je op de pagina **Expert**.
- Onder **Zelf reeksen kiezen** staan alleen de meetwaarden die je warmtepomp levert.
- De COP van een periode is de som van de warmte gedeeld door de som van de stroom. In de lijn staat alleen een COP als er in dat punt minstens 20 Wh stroom is gebruikt.
- Stond Homey of de app uit, dan blijft er een gat. **Gemeten** geeft aan welk deel van de tijd is gemeten.
- De tijden volgen de tijdzone van Homey, ook in het CSV-bestand.
- Met de apparaatinstelling **Meetwaarden bewaren** zet je de opname uit. De app wist dan de bewaarde waarden en wijzigingen.

### Als een pagina niet opent

Loop deze punten na:

1. controleer of Homey en je browser op hetzelfde netwerk zitten;
2. controleer het IP-adres van Homey;
3. herstart de app of het apparaat als de dashboardserver nog niet gestart is;
4. controleer of poort `8090` niet geblokkeerd wordt.

**Toegangscode voor wijzigen:** meekijken kan zonder code. Voor het wijzigen van waarden vraagt het dashboard één keer per browser om de toegangscode. Je vindt die in Homey bij de instellingen van de warmtepomp, onder **Toegangscode live monitoring**. Met **Nieuwe toegangscode maken** vervalt de oude code in alle browsers. Na vijf onjuiste codes wacht het dashboard een minuut. Gebruik de dashboards alleen op een vertrouwd netwerk en stel ze niet open naar internet.

Gebruik het expertdashboard zorgvuldig: schrijfbare Modbus-registers kunnen het gedrag van de warmtepomp wijzigen.
