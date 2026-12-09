// Comando katana-cli: cliente do backend no PC. Subcomandos são acrescentados por cada funcionalidade
// (login, presets, takes, posts, bug/idea). Configuração em ~/.config/katana/ (config.json + credentials, 0600).
package main

import (
	"fmt"
	"os"
	"sort"
)

// command é um subcomando; cada arquivo cmd_<nome>.go se registra em init().
type command struct {
	summary string
	run     func(args []string) error
}

var commands = map[string]command{}

func register(name, summary string, run func([]string) error) {
	commands[name] = command{summary, run}
}

func usage() {
	fmt.Fprintln(os.Stderr, "uso: katana-cli <comando> [argumentos]\n\ncomandos:")
	names := make([]string, 0, len(commands))
	for n := range commands {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		fmt.Fprintf(os.Stderr, "  %-12s %s\n", n, commands[n].summary)
	}
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	c, ok := commands[os.Args[1]]
	if !ok {
		usage()
		os.Exit(2)
	}
	if err := c.run(os.Args[2:]); err != nil {
		fmt.Fprintln(os.Stderr, "erro:", err)
		os.Exit(1)
	}
}

func init() {
	register("version", "mostra a versão", func([]string) error { fmt.Println("katana-cli dev"); return nil })
}
