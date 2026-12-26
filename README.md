# still-running

You start a training run, a build or a deployment, and then you keep asking: is it done? This Claude Code plugin shows what you still have
running on other platforms, tells you when it ends, and lets Claude carry on from there.

    Runs: blend 7 pending 34 min · trainer running 2 h, $1.20 so far · shop builds: Light mode in progress 4 min [ All ]

## The first minute

1. In a terminal session of Claude Code, type

       /plugin install still-running --marketplace notTheForce/still-running

   Answer `y` to add the marketplace, then press Enter to install it for yourself in every project.

2. A line above the prompt says that it's on and what it watches. Kaggle and RunPod are found by themselves, if you use them.
3. Type `/runs`. Projects in your folder that can be watched have a button:

       Running now
       • blend 7
         Kaggle, pending 34 min

       Watched
       Kaggle: checked 14:02

       Add
       Expo builds of Shop [ Add ]
       Vercel deployments of shop-site [ Add ]
       Airflow, Slurm, your own script or anything else [ Ask Claude ]

For anything without a button, say it in your own words, for example "also watch my Airflow runs at http://localhost:8080". Claude finds the
command for it. You see that command and decide.

## What you get

- **A line above the prompt** in every open window, only while something runs.
- **A desktop notification** when a run ends, with the score or the state. The result stays above the prompt until your next message.
- **Claude carries on by itself.** Say "run the training, and when it has ended, compare the results". Claude stops, and gets a message in that
  session when the run is over.
- **The times.** If no window was open when a run ended, you get "ended between 22:08 and 07:30", not a made-up time.

The checks don't use Claude, so waiting costs no tokens.

## Platforms

| Platform | How | Tried with |
|---|---|---|
| Kaggle notebooks and submissions | by itself, if you're logged in. It uses the `kaggle` command, or has `uvx` download it | a real account |
| RunPod pods | by itself, if RunPod's MCP server is connected in Claude Code | a real account, but no running pod yet |
| Expo builds | button in `/runs` | a real project |
| Vercel deployments | button in `/runs` | a real project |
| GitHub Actions | button in `/runs`, or tell Claude the repository | a public repository, through Claude |
| Airflow | tell Claude | Airflow 3 |
| anything else that can print its runs as JSON | tell Claude | a small script |

It reads all these lists with the same code: it looks for an ID, a name, a state and times, whatever the fields are called, and knows the usual
words for a state, from `IN_PROGRESS` to `upstream_failed`. A list that it can't read is not added, and it says why.

## Good to know

- **A Claude Code window has to be open.** One is enough, in any folder. With several, only one of them asks the platforms.
- It checks every 2 minutes while something runs, otherwise every 15, and right after Claude has started something.
- **What you add runs again and again, with your rights and your logins.** So read a command before you say yes. Never put a key or password into
  it. Claude is told to use a small script instead, which reads the key from a file or the environment.
- If a platform doesn't answer, the line says when it last did. Nothing is called finished because of an error.
- Kaggle doesn't say how long a notebook has been in the queue, so that time is counted from when the plugin first saw it. Of a notebook
  with several versions running, it sees the newest.
- The list stays on your computer, in Claude Code's own folder. Claude sees it when it uses the plugin's two tools, which add roughly 500
  tokens to a session.
- It needs Claude Code 2.1.358 or newer. So far it was only tried in a terminal on Windows. Notifications on macOS and Linux are untested.
- To remove it, type `/plugin uninstall still-running@still-running`.

## Licence

MIT. If it reads the list of your platform wrong, open an issue with the names of the fields, without your data.
