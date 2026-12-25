package main

import (
	"context"
	"time"
)

// Connections stay open when the user switches to another one, so that
// switching back is quick. One that was not used for idleAfter is closed;
// the next request opens it again. Automatic refreshes count as use (a page
// that refreshes itself is being watched), and so does every command that
// runs (followed logs, terminals, transfers).

const (
	idleAfter = 30 * time.Minute
	idleCheck = time.Minute
)

// wallNow is the time without Go's monotonic clock, which stands still while
// the computer sleeps: that time counts as idle too.
func wallNow() time.Time { return time.Now().Round(0) }

// hold marks s as in use until the returned function is called: followed
// logs, terminals and transfers keep the connection open however long they
// run.
func (a *App) hold(s *server) func() {
	a.mu.Lock()
	s.busy++
	a.mu.Unlock()
	return func() {
		a.mu.Lock()
		s.busy--
		s.used = wallNow()
		a.mu.Unlock()
	}
}

// touch marks s as used now.
func (a *App) touch(s *server) {
	a.mu.Lock()
	s.used = wallNow()
	a.mu.Unlock()
}

// Disconnect closes the connection name and stops its commands (followed
// logs, terminals, transfers). The UI asks first when commands are running.
func (a *App) Disconnect(name string) {
	a.mu.Lock()
	s := a.servers[name]
	delete(a.servers, name)
	a.mu.Unlock()
	if s != nil {
		s.close()
	}
}

// Running returns how many commands run on connection name (started with
// Start and not ended): disconnecting or changing the connection stops them.
func (a *App) Running(name string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s := a.servers[name]; s != nil {
		return s.busy
	}
	return 0
}

// idleLoop looks for idle connections every interval until the app exits.
func (a *App) idleLoop(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			a.closeIdle(now.Round(0))
		}
	}
}

// closeIdle closes the connections not used since idleAfter before now and
// tells the UI.
func (a *App) closeIdle(now time.Time) {
	idle := func(s *server) bool { return s.busy == 0 && now.Sub(s.used) >= idleAfter }
	a.mu.Lock()
	found := map[string]*server{}
	for name, s := range a.servers {
		if idle(s) {
			found[name] = s
		}
	}
	a.mu.Unlock()
	for name, s := range found {
		// It may have been used, closed or replaced meanwhile.
		a.mu.Lock()
		ok := a.servers[name] == s && idle(s)
		if ok {
			delete(a.servers, name)
		}
		a.mu.Unlock()
		if ok {
			s.close()
			a.emit("conn:idle", name)
		}
	}
}
