# Testes e ferramentas do afinador no host (gcc): make test | make tuner_wav
CC ?= gcc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra -Wshadow -Wno-unused-function
LDLIBS = -lm
BUILD = build

all: test

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/test_tuner: test_tuner.c tuner.c tuner.h synth.h | $(BUILD)
	$(CC) $(CFLAGS) -o $@ test_tuner.c tuner.c $(LDLIBS)

$(BUILD)/tuner_wav: tuner_wav.c tuner.c tuner.h | $(BUILD)
	$(CC) $(CFLAGS) -o $@ tuner_wav.c tuner.c $(LDLIBS)

test: $(BUILD)/test_tuner
	./$(BUILD)/test_tuner

tuner_wav: $(BUILD)/tuner_wav

clean:
	rm -rf $(BUILD)

.PHONY: all test tuner_wav clean
