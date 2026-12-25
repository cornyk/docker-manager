# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) instead, and include
the steps to reproduce and the affected version. You should get a reply within a week.

## How the app handles credentials and servers

- SSH passwords and key passphrases are kept in the local config file only and are
  sent nowhere except to the server (or jump host) of that connection.
- Stored passwords never travel back to the UI layer: the connection editor shows
  empty password fields ("leave empty to keep"), and testing a connection reuses the
  stored values inside the backend.
- The config file is created and rewritten with mode `0600`, through a temporary file
  that replaces it atomically. The app does not encrypt the file; protect it like any
  other secret, and prefer private keys and the SSH agent over passwords.
- Host keys of servers and jump hosts are verified against `~/.ssh/known_hosts` and
  the app's own `known_hosts`. An unknown key is only trusted after the user confirms
  its fingerprint; a changed key is always refused.
- Every action runs the docker command (through `sudo -n` when configured) with an
  argument list. Over SSH the arguments are quoted for the server's shell, so text
  typed in a form is never run as a shell command; locally no shell is involved.
- Passwords for `docker login` and the content of secrets go through standard input,
  never the command line. The command history and the "last command" bar hide the
  values of `--password`, and of environment variables and build arguments whose
  names look secret (`*PASSWORD*`, `*TOKEN*`, `*KEY*`, …).
- Listing and refreshing never change anything. Removing, stopping, pruning and the
  like are confirmed first, showing the command that will run.
- The app needs the same rights as the docker command: with sudo, that is root on the
  server. Use a dedicated user and restrict what it may do there if that matters.
