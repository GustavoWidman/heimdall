# heimdall

![rust](https://img.shields.io/badge/rust-2024-orange?logo=rust)
![svelte](https://img.shields.io/badge/svelte-5-ff3e00?logo=svelte)
![nix](https://img.shields.io/badge/nix-flake-5277C3?logo=nixos)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

a watchman for your context switches. it won't stop you, but it will write down
the time.

you tap a task whenever you turn to it, and heimdall draws the day as a ribbon,
one stretch of color per task. juggle two things at once and the stretch is
striped with both. it counts how often you switched, asks why, and lets you note
how the day felt, so a month later you can see what the crowded days cost.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/today-dark.webp">
  <img src="docs/today-light.webp" alt="today on a desktop, over a made-up thursday: the day so far as a ribbon of colors with three striped stretches of juggling, the two tasks held at 15:42 with a timer, the board of six tasks with their tags and tallies, and on the right each switch with its reason">
</picture>

- **it works offline.** install it on your phone and it opens without a network.
  every tap is stored on the device first and synced later.
- **you host it.** one small rust server, one sqlite file, one password. nobody
  else ever sees your days.
- **there are no streaks.** nothing to break, no score and no goal. a day is only
  ever compared with your own usual days.

named after the norse god who keeps watch at the end of the rainbow bridge, needs
less sleep than a bird and hears the grass grow. so, the original attention
problem. the ribbon is called bifröst, after the bridge.

## why

it started as a paper notebook, one tick per context switch. a notebook can tell
you that tuesday had 41 ticks. it can't tell you which task kept pulling you out
of the others, how much of the day went to two things at once, or whether the
days that ended in a headache looked like that one.

time trackers want to know what to bill, and habit trackers want you back
tomorrow. this only wants to be the notebook, with a better memory.

## try it

the demo is three months of somebody who doesn't exist, on a real server that
throws its data away when you stop it. it takes
[rustup](https://rustup.rs) and [bun](https://bun.sh):

```bash
git clone https://github.com/GustavoWidman/heimdall
cd heimdall
cargo build --release
cd web
bun install
bun run build
bun scripts/demo.ts
```

then open `http://127.0.0.1:7979` and sign in with `bifrost`. with nix,
`nix develop -c demo` in the clone does all of that.

## what counts as a switch

bounce between two things fast enough and ticking every bounce is silly, but
ticking once is a lie. so heimdall keeps track of what you're holding:

- **tap** a task and it's the only thing you hold.
- **hold** a task down and it joins what you already hold. two or more at once is
  a juggle. hold one of them again to let go of it.
- **rest** is a break. coming back to the same task afterwards isn't a switch.

a switch is a task coming in that you weren't holding:

| you go from | to | is it a switch? |
| --- | --- | --- |
| a | b | yes |
| a | a and b | yes, b came in |
| a and b | b | no, you only let go of a |
| a | rest, then a | no, you came back |
| a | rest, then b | yes, once |

bouncing inside a juggle counts for nothing. it shows up as juggling time
instead. quick taps are a juggle too: leave a task again within five minutes and
it joins what you were holding, so a glance at chat and back is a short juggle
and not two switches.

**load** is focus time weighed by how much you held, so a minute on three tasks
counts as three. it tells a long day from a crowded one.

a day starts at 04:00, because a switch at 01:30 belongs to the day you're still
in. that hour and the five minutes are settings, and changing either one
re-reads every day you ever logged.

## tags

a task can have one tag, like `work` or `college`. with tags, a switch is
**hard** when the task you turn to has another tag than everything you were
holding, and **soft** when it shares one. going from one pull request to the next
is soft. going from the pull request to your thesis is hard. if a tag is missing
where it would decide, the switch stays unsorted.

hard switches are counted next to the total, and insights splits your time by
tag. tags are looked up when a screen is drawn, so tagging an old task sorts its
past switches too.

## a day with it

in the morning you build the board. yesterday's leftovers and the long-running
tasks are one tap away. through the day you tap what you turn to, or press `1` to
`9` on a keyboard.

after a switch a small toast asks why: `done`, `blocked`, `urge` or `pulled`. you
can ignore it and it leaves in four seconds. if the task you just left is due
soon, it mentions that as well.

you will forget to tick. everyone does. the same toast has an `undo` for the
wrong tap and an `earlier` that moves a tick back by 5 minutes to an hour, and
"forgot to tick?" logs one at any time of the day. the counts follow from the
ticks, so fixing one fixes everything after it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/phone-dark.webp">
  <img src="docs/phone-light.webp" alt="three screens of a phone, side by side: today with its ribbon, the juggle in focus and the board, the week as one ribbon per day on a shared scale of hours with its totals under it, and the month as a calendar shaded by switches with headaches and laughs marked">
</picture>

in the evening there's a check-in. stress, mental strain, mood, sleep, headache
and whether you could switch off from work take a tap each, and so do crying and
laughing. every question is optional. they lean on single-item stress measures,
burnout inventories, the consensus sleep diary and headache diaries, but boiled
down to one tap they're only good for comparing you with yourself.

## looking back

week, month and year put the days next to each other. insights reads the last 7,
30 or 90 days: your usual number of switches, when and why you switch, how long
you stay on one thing, and strain drawn under each day's switches.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.webp">
  <img src="docs/insights-light.webp" alt="insights over 30 made-up days: a bar of switches for each day against the usual range, what stands out, stress and strain under each day's switches, and the reasons for switching day by day">
</picture>

it shows patterns, not causes, and it isn't a medical tool. a headache that is
new, severe or frequent is a question for a doctor, not for a bar chart.

## running it

heimdall needs https. browsers only let a page work offline over https (or on
`localhost`), and the session cookie is marked secure. so the server listens on
`127.0.0.1:7979` and something that has a certificate goes in front.

### nixos

```nix
# flake.nix
inputs.heimdall.url = "github:GustavoWidman/heimdall/stable";
```

```nix
# the machine that serves it
{ config, inputs, ... }:
{
  imports = [ inputs.heimdall.nixosModules.default ];

  services.heimdall = {
    enable = true;
    virtualHost = "heimdall.example.com";
    passwordHashFile = config.age.secrets.heimdall-hash.path;
  };
}
```

`nix run github:GustavoWidman/heimdall -- hash-password` asks for a password and
prints the hash that goes in that file.

`heimdall.service` runs as a dynamic user with the usual systemd hardening and
gets the hash as a systemd credential, so the file can stay readable by root
alone. with `virtualHost` set, caddy serves the web app from its files and sends
only `/api` to the server.

| option | default | what it is |
| --- | --- | --- |
| `enable` | `false` | run the server |
| `virtualHost` | none | the host name the proxy serves heimdall at |
| `proxy` | `"caddy"` | which proxy that is, `"caddy"` or `"upstreamer"` |
| `passwordHashFile` | required | the file with the password's hash |
| `listen` | `127.0.0.1:7979` | where the server listens |
| `dataDir` | `/var/lib/heimdall` | where the database lives, somewhere under `/var/lib` |
| `package` | this flake's | the server, with the web app it serves |

`proxy = "upstreamer"` uses [upstreamer](https://github.com/GustavoWidman/upstreamer),
my own reverse proxy. import its nixos module too, and set the host's tls on
`services.upstreamer.virtualHosts`.

### anywhere else

build it as in [try it](#try-it), then:

```bash
# asks for the password twice and prints its hash
target/release/heimdall hash-password > password-hash

# the server, and the web app with it
target/release/heimdall --data-dir data --web-dir web/build \
  --password-hash-file password-hash
```

and a caddy in front gets the certificate:

```text
heimdall.example.com {
	reverse_proxy 127.0.0.1:7979
}
```

another proxy works as well, as long as it passes the `Host` header through and
sets `X-Forwarded-Proto`. the server refuses a write from any other origin, and
those two are how it knows its own. every flag has an environment variable, and
`heimdall --help` lists both.

on a phone, open the site and add it to the home screen. that's the app.

## how it works

all the thinking happens in the browser. a tap becomes a small change record
with the time and what you did: a tap, a hold, a rest. it goes into indexeddb and
onto the screen, and then to the server. what it means is never stored. switches,
juggles and load are worked out from the taps each time, by the same code on
every device, and that's why fixing an old tick or changing a setting re-reads
the past.

the server knows nothing about switching. it keeps every record byte for byte in
the order it arrived, hands out whatever a device hasn't seen, and pokes the
devices that are listening when something new comes in. each field of a record
carries a clock and the latest write wins, so two devices that were both offline
end up the same whichever one comes back first.

every device holds a copy of everything. if the server loses its database, start
it on an empty one: each device notices and sends back what it has.

## backups

`sqlite3 heimdall.db ".backup copy.db"` copies the database while the server runs.
to go back to a copy, stop the server and, in the data directory:

```bash
rm -f heimdall.db-wal heimdall.db-shm
cp copy.db heimdall.db
sqlite3 heimdall.db "delete from server"
```

that last line makes the server introduce itself as a new one when it starts. each
device then sends back everything it holds, so what happened after the copy was
made isn't lost as long as one device saw it. you stay signed in on the devices
the copy knows.

changing the password signs out every device. their unsent taps wait until you
sign in again.

## what stays put

through every 1.x release:

- **your data.** a new server opens the database of any older one, back to 0.1,
  and an older 1.x server opens a newer one's, so an upgrade can be undone. what a
  browser holds is carried along the same way.
- **the sync format.** `contract/sync.json` describes it and the tests on both
  sides read it. a phone that hasn't reloaded into the new build yet keeps
  syncing.
- **the export.** `version` stays 1. fields may be added.
- **the setup.** the module's options, the flags and their environment variables
  keep their names and meaning.

how a day is counted can still get better. that changes the numbers a screen
shows, past days too, and never the taps under them.

## sharp edges

- **it's for one person.** there's one password and one set of days. a second
  person needs a second server.
- **you have to tap.** heimdall doesn't watch your windows or your calendar. a day
  you don't tick is a gap in the ribbon, and it will not hold it against you.
- **a wrong password makes everyone wait.** the pause doubles up to 30 seconds and
  is shared, so somebody guessing at your server slows down your own sign-in too.
  devices already signed in don't notice.
- **the export is for reading.** settings has a button that saves everything as
  one json file, but nothing imports it. for a backup, [copy the
  database](#backups).

## file structure

```text
.
├── .github/              # checks for every pull request, releases to the cache
├── contract/             # the wire format, read by the tests on both sides
├── docs/                 # the pictures above, and the card a link unfurls into
├── flake.nix             # the package, the module, the checks and a dev shell
├── nix/
│   ├── package.nix       # the server and the web app, with their checks
│   ├── module.nix        # services.heimdall, and the vm that tests it
│   ├── heimdall.caddy    # what caddy serves for virtualHost
│   └── shell.nix         # the dev shell's commands
├── src/                  # the server. axum and sqlite
└── web/
    ├── src/lib/domain/   # the rules: switches, days, tags, statistics
    ├── src/lib/replica/  # change records, merging, indexeddb and the sync loop
    ├── src/lib/app/      # the one module the screens talk to
    ├── src/lib/ui/       # the ribbon, the eye and everything shared
    ├── tests/            # a phone's and a desktop's browser on a real server
    └── scripts/          # the made-up life, the size budgets and the timings
```

## releases

the version lives in `Cargo.toml`, and a pull request has to raise it unless it's
labeled `no-release`. once a new version lands on `main`, ci builds it for
x86_64-linux, aarch64-linux and aarch64-darwin, pushes it to
`https://cache.r3dlust.com`, tags the release and moves the `stable` branch to it. to
download that build and skip compiling it, follow `stable` and use the cache:

```nix
nix.settings = {
  substituters = [ "https://cache.r3dlust.com" ];
  trusted-public-keys = [
    "cache.r3dlust.com-1:Wdkf9mes2ued0P7C7CL3Jax1b4KPuJwQpM3h4G/Z+yI="
  ];
};
```

leave heimdall's own `nixpkgs` alone (no `inputs.nixpkgs.follows`), because the
cache only holds the build of its exact inputs.

## hacking on it

```bash
nix develop          # the toolchains and the commands below
demo                 # heimdall over a made-up life, at http://127.0.0.1:7979
e2e                  # the app on a phone (webkit) and a desktop (chromium)
perf                 # load, tap and render times of the production build
pictures             # takes the pictures in this readme again
lock-web             # after changing web/bun.lock
nix flake check      # everything, and on x86_64-linux the browsers and a vm as well
```

for the web app alone, `bun run dev` in `web/` is enough. it has no server to
sync with there, and doesn't mind.

---

if you catch yourself polishing the tags instead of doing the task, that's a
switch. tick it.
