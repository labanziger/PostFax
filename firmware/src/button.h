#pragma once
#include <Arduino.h>

// Button on PIN_BUTTON, wired to 3.3 V, internal pull-down.
// settings.buttonNormallyClosed inverts the logic for a button that opens when pressed.
enum class ButtonEvent : uint8_t { None, Short, Double, Long, Portal };

void buttonBegin();
ButtonEvent buttonPoll();   // call every loop
bool buttonIsPressed();     // debounced level
const char* buttonEventName(ButtonEvent e);
