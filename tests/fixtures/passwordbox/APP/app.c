#include "app.h"
#include "delay.h"
#include "buzzer.h"
#include "servo.h"
#include "encoder.h"
#include "key.h"
#include "oled.h"
#include "storage.h"
#include "w25q.h"
#include <string.h>

#define PIN_LEN               4
#define MAX_ATTEMPTS          3
#define LOCKOUT_MS            30000UL
#define ALARM_MS              4000UL
#define MESSAGE_MS            3000UL
#define AUTO_LOCK_MS          20000UL
#define DISPLAY_PERIOD_MS     50UL

/* Change these two values if the lock tongue direction is reversed. */
#define SERVO_LOCK_ANGLE      0
#define SERVO_UNLOCK_ANGLE    180

typedef enum
{
  ST_INPUT_PIN = 0,
  ST_OPEN,
  ST_CHANGE_NEW,
  ST_CHANGE_CONFIRM,
  ST_ALARM,
  ST_LOCKOUT,
  ST_MESSAGE
} AppState_t;

static StorageData s_store;
static AppState_t s_state = ST_INPUT_PIN;
static uint8_t s_entry[PIN_LEN];
static uint8_t s_pos;
static uint8_t s_newPin[PIN_LEN];
static uint32_t s_stateSince;
static uint32_t s_lastActivity;
static uint32_t s_lastFlush;
static uint32_t s_lastScan;
static uint8_t s_dirty;
static uint8_t s_force;
static uint16_t s_lastSec;
static char s_msg[20];
static AppState_t s_msgNext;

static void App_EnterState(AppState_t st);
static void App_Render(void);
static void App_RefreshNow(void);
static void App_OnKey(uint8_t key);
static void App_OnEncoder(int8_t delta);
static void App_Tick(uint32_t now);
static void LockBox(void);
static void UnlockBox(void);
static void EnterLockout(void);
static void SubmitPin(void);
static void SubmitNewPin(void);

static uint8_t StrAppend(char *dst, uint8_t pos, const char *src)
{
  while (*src != '\0')
  {
    dst[pos++] = *src++;
  }
  dst[pos] = '\0';
  return pos;
}

static uint8_t UIntAppend(char *dst, uint8_t pos, uint16_t value)
{
  char tmp[6];
  uint8_t n = 0;

  if (value == 0)
  {
    dst[pos++] = '0';
    dst[pos] = '\0';
    return pos;
  }

  while (value > 0)
  {
    tmp[n++] = (char)('0' + (value % 10));
    value /= 10;
  }
  while (n > 0)
  {
    dst[pos++] = tmp[--n];
  }
  dst[pos] = '\0';
  return pos;
}

static void PrintCentered(uint8_t page, const char *str, uint8_t big)
{
  uint16_t len = (uint16_t)strlen(str);
  uint16_t width;
  uint16_t x;

  width = big ? (uint16_t)(len * 8) : (uint16_t)(len * 6);
  if (width >= 128)
  {
    x = 0;
  }
  else
  {
    x = (uint16_t)((128 - width) / 2);
  }
  OLED_Print((uint8_t)x, page, str, big);
}

static void RenderPinSlots(uint8_t page, uint8_t pos, const uint8_t *digits)
{
  uint8_t i;
  uint8_t x = 30;
  char ch[2];

  ch[1] = '\0';
  for (i = 0; i < PIN_LEN; i++)
  {
    if (i < pos)
    {
      ch[0] = '*';
    }
    else if (i == pos)
    {
      ch[0] = (char)('0' + digits[i]);
    }
    else
    {
      ch[0] = '_';
    }
    OLED_Print((uint8_t)(x + i * 20), page, ch, 1);
  }
}

static void App_Render(void)
{
  uint32_t elapsed;
  uint32_t remainMs;
  uint16_t sec;
  uint8_t p;
  char line[24];

  OLED_Clear();

  switch (s_state)
  {
    case ST_INPUT_PIN:
      PrintCentered(0, "PASSWORD", 1);
      RenderPinSlots(3, s_pos, s_entry);
      PrintCentered(6, "ROTATE K1:A3 NEXT", 0);
      PrintCentered(7, "K2:BACK K3:CLEAR", 0);
      break;

    case ST_OPEN:
      PrintCentered(0, "OPEN", 1);
      PrintCentered(2, "K1:CHANGE PIN", 1);
      PrintCentered(4, "K3:LOCK", 1);
      elapsed = (uint32_t)(Delay_GetTick() - s_lastActivity);
      remainMs = (elapsed < AUTO_LOCK_MS) ? (AUTO_LOCK_MS - elapsed) : 0;
      sec = (uint16_t)((remainMs + 999) / 1000);
      p = StrAppend(line, 0, "AUTO LOCK ");
      p = UIntAppend(line, p, sec);
      (void)StrAppend(line, p, "S");
      PrintCentered(7, line, 0);
      break;

    case ST_CHANGE_NEW:
      PrintCentered(0, "NEW PIN", 1);
      RenderPinSlots(3, s_pos, s_entry);
      PrintCentered(6, "K1:NEXT K2:BACK", 0);
      PrintCentered(7, "K3:CANCEL", 0);
      break;

    case ST_CHANGE_CONFIRM:
      PrintCentered(0, "CONFIRM PIN", 1);
      RenderPinSlots(3, s_pos, s_entry);
      PrintCentered(6, "K1:NEXT K2:BACK", 0);
      PrintCentered(7, "K3:CANCEL", 0);
      break;

    case ST_ALARM:
      PrintCentered(0, "WRONG PIN", 1);
      p = StrAppend(line, 0, "ATTEMPT ");
      p = UIntAppend(line, p, s_store.failCount);
      (void)StrAppend(line, p, "/3");
      PrintCentered(3, line, 1);
      PrintCentered(7, "PLEASE TRY AGAIN", 0);
      break;

    case ST_LOCKOUT:
      PrintCentered(0, "LOCKED", 1);
      elapsed = (uint32_t)(Delay_GetTick() - s_stateSince);
      remainMs = (elapsed < LOCKOUT_MS) ? (LOCKOUT_MS - elapsed) : 0;
      sec = (uint16_t)((remainMs + 999) / 1000);
      p = StrAppend(line, 0, "WAIT ");
      p = UIntAppend(line, p, sec);
      (void)StrAppend(line, p, " S");
      PrintCentered(3, line, 1);
      PrintCentered(7, "TOO MANY ERRORS", 0);
      break;

    case ST_MESSAGE:
      PrintCentered(2, s_msg, 1);
      if (s_msgNext == ST_CHANGE_NEW)
      {
        PrintCentered(7, "ENTER NEW PIN AGAIN", 0);
      }
      else
      {
        PrintCentered(7, "K1:CHANGE K3:LOCK", 0);
      }
      break;

    default:
      break;
  }
}

static void App_RefreshNow(void)
{
  App_Render();
  OLED_Flush();
  s_dirty = 0;
  s_force = 0;
  s_lastFlush = Delay_GetTick();
}

static void App_EnterState(AppState_t st)
{
  s_state = st;
  s_stateSince = Delay_GetTick();
  s_lastSec = 0xFFFF;
  s_dirty = 1;
  s_force = 1;
}

static void LockBox(void)
{
  memset(s_entry, 0, PIN_LEN);
  s_pos = 0;
  App_EnterState(ST_INPUT_PIN);
  App_RefreshNow();
  Servo_SweepTo(SERVO_LOCK_ANGLE);
  s_lastScan = Delay_GetTick();
}

static void UnlockBox(void)
{
  s_lastActivity = Delay_GetTick();
  App_EnterState(ST_OPEN);
  App_RefreshNow();
  Buzzer_Beep(60);
  Servo_SweepTo(SERVO_UNLOCK_ANGLE);
  s_lastActivity = Delay_GetTick();
  s_lastSec = 0xFFFF;
  s_dirty = 1;
  s_lastScan = Delay_GetTick();
}

static void EnterLockout(void)
{
  memset(s_entry, 0, PIN_LEN);
  s_pos = 0;
  App_EnterState(ST_LOCKOUT);
  App_RefreshNow();
  Buzzer_Error();
  Servo_SweepTo(SERVO_LOCK_ANGLE);
  s_lastScan = Delay_GetTick();
}

static void SubmitPin(void)
{
  if (memcmp(s_entry, s_store.pin, PIN_LEN) == 0)
  {
    memset(s_entry, 0, PIN_LEN);
    s_pos = 0;
    if (s_store.failCount != 0)
    {
      s_store.failCount = 0;
      (void)Storage_Save(&s_store);
    }
    UnlockBox();
  }
  else
  {
    memset(s_entry, 0, PIN_LEN);
    s_pos = 0;
    if (s_store.failCount < 255)
    {
      s_store.failCount++;
    }
    (void)Storage_Save(&s_store);

    if (s_store.failCount >= MAX_ATTEMPTS)
    {
      EnterLockout();
    }
    else
    {
      App_EnterState(ST_ALARM);
      App_RefreshNow();
      Buzzer_Error();
      s_lastScan = Delay_GetTick();
    }
  }
}

static void SubmitNewPin(void)
{
  uint8_t ok;

  if (memcmp(s_entry, s_newPin, PIN_LEN) == 0)
  {
    memcpy(s_store.pin, s_newPin, PIN_LEN);
    s_store.failCount = 0;
    ok = Storage_Save(&s_store);
    s_store.usingDefault = 0;

    memset(s_entry, 0, PIN_LEN);
    s_pos = 0;
    if (ok)
    {
      (void)StrAppend(s_msg, 0, "PIN SAVED");
    }
    else
    {
      (void)StrAppend(s_msg, 0, "SAVE ERROR");
    }
    s_msgNext = ST_OPEN;
    App_EnterState(ST_MESSAGE);
    App_RefreshNow();
    if (ok)
    {
      Buzzer_Beep(100);
    }
    else
    {
      Buzzer_Error();
    }
  }
  else
  {
    memset(s_entry, 0, PIN_LEN);
    s_pos = 0;
    (void)StrAppend(s_msg, 0, "MISMATCH");
    s_msgNext = ST_CHANGE_NEW;
    App_EnterState(ST_MESSAGE);
    App_RefreshNow();
    Buzzer_Error();
  }
  s_lastScan = Delay_GetTick();
}

static void App_OnKey(uint8_t key)
{
  if (key == KEY_EVENT_NONE)
  {
    return;
  }

  switch (s_state)
  {
    case ST_INPUT_PIN:
      if (key == KEY_EVENT_CONFIRM)
      {
        Buzzer_Beep(15);
        if (s_pos < PIN_LEN - 1)
        {
          s_pos++;
          s_dirty = 1;
        }
        else
        {
          SubmitPin();
        }
      }
      else if (key == KEY_EVENT_CANCEL)
      {
        Buzzer_Beep(15);
        if (s_pos > 0)
        {
          s_pos--;
        }
        s_dirty = 1;
      }
      else if (key == KEY_EVENT_LOCK)
      {
        Buzzer_Beep(15);
        memset(s_entry, 0, PIN_LEN);
        s_pos = 0;
        s_dirty = 1;
        s_force = 1;
      }
      break;

    case ST_OPEN:
      s_lastActivity = Delay_GetTick();
      if (key == KEY_EVENT_CONFIRM)
      {
        Buzzer_Beep(15);
        memset(s_entry, 0, PIN_LEN);
        s_pos = 0;
        App_EnterState(ST_CHANGE_NEW);
      }
      else if (key == KEY_EVENT_LOCK)
      {
        Buzzer_Beep(15);
        LockBox();
        return;
      }
      break;

    case ST_CHANGE_NEW:
    case ST_CHANGE_CONFIRM:
      if (key == KEY_EVENT_CONFIRM)
      {
        Buzzer_Beep(15);
        if (s_pos < PIN_LEN - 1)
        {
          s_pos++;
          s_dirty = 1;
        }
        else if (s_state == ST_CHANGE_NEW)
        {
          memcpy(s_newPin, s_entry, PIN_LEN);
          memset(s_entry, 0, PIN_LEN);
          s_pos = 0;
          App_EnterState(ST_CHANGE_CONFIRM);
        }
        else
        {
          SubmitNewPin();
        }
      }
      else if (key == KEY_EVENT_CANCEL)
      {
        Buzzer_Beep(15);
        if (s_pos > 0)
        {
          s_pos--;
        }
        s_dirty = 1;
        s_force = 1;
      }
      else if (key == KEY_EVENT_LOCK)
      {
        Buzzer_Beep(15);
        memset(s_entry, 0, PIN_LEN);
        s_pos = 0;
        s_lastActivity = Delay_GetTick();
        App_EnterState(ST_OPEN);
      }
      break;

    default:
      break;
  }
}

static void App_OnEncoder(int8_t delta)
{
  int16_t v;

  if (delta == 0)
  {
    return;
  }

  switch (s_state)
  {
    case ST_INPUT_PIN:
    case ST_CHANGE_NEW:
    case ST_CHANGE_CONFIRM:
      v = (int16_t)s_entry[s_pos] + (int16_t)delta;
      while (v < 0)
      {
        v += 10;
      }
      while (v > 9)
      {
        v -= 10;
      }
      s_entry[s_pos] = (uint8_t)v;
      s_dirty = 1;
      break;

    case ST_OPEN:
      s_lastActivity = Delay_GetTick();
      s_dirty = 1;
      break;

    default:
      break;
  }
}

static void App_Tick(uint32_t now)
{
  uint32_t elapsed;
  uint32_t remainMs;
  uint16_t sec;

  elapsed = (uint32_t)(now - s_stateSince);

  switch (s_state)
  {
    case ST_ALARM:
      if (elapsed >= ALARM_MS)
      {
        memset(s_entry, 0, PIN_LEN);
        s_pos = 0;
        App_EnterState(ST_INPUT_PIN);
      }
      break;

    case ST_LOCKOUT:
      if (elapsed >= LOCKOUT_MS)
      {
        s_store.failCount = 0;
        (void)Storage_Save(&s_store);
        memset(s_entry, 0, PIN_LEN);
        s_pos = 0;
        App_EnterState(ST_INPUT_PIN);
      }
      else
      {
        remainMs = LOCKOUT_MS - elapsed;
        sec = (uint16_t)((remainMs + 999) / 1000);
        if (sec != s_lastSec)
        {
          s_lastSec = sec;
          s_dirty = 1;
        }
      }
      break;

    case ST_OPEN:
      remainMs = (uint32_t)(now - s_lastActivity);
      if (remainMs >= AUTO_LOCK_MS)
      {
        LockBox();
      }
      else
      {
        remainMs = AUTO_LOCK_MS - remainMs;
        sec = (uint16_t)((remainMs + 999) / 1000);
        if (sec != s_lastSec)
        {
          s_lastSec = sec;
          s_dirty = 1;
        }
      }
      break;

    case ST_MESSAGE:
      if (elapsed >= MESSAGE_MS)
      {
        if (s_msgNext == ST_OPEN)
        {
          s_lastActivity = Delay_GetTick();
          App_EnterState(ST_OPEN);
        }
        else
        {
          memset(s_entry, 0, PIN_LEN);
          s_pos = 0;
          App_EnterState(s_msgNext);
        }
      }
      break;

    default:
      break;
  }
}

void App_Init(void)
{
  memset(s_entry, 0, PIN_LEN);
  memset(s_newPin, 0, PIN_LEN);
  s_pos = 0;
  s_dirty = 1;
  s_force = 1;
  s_lastSec = 0xFFFF;
  s_msg[0] = '\0';
  s_msgNext = ST_OPEN;

  Delay_Init();
  Buzzer_Init();
  Key_Init();
  Encoder_Init();
  Servo_Init();
  OLED_Init();
  W25Q_Init();
  Storage_Init(&s_store);

  /* Power-on recovery: hold S1 (K1 / PA3) for 3 seconds to reset PIN to 1234. */
  if (Key_ConfirmDown())
  {
    uint8_t i;
    uint8_t held = 1;

    OLED_Clear();
    PrintCentered(2, "HOLD S1 3S", 1);
    PrintCentered(4, "RESET PIN TO 1234", 0);
    OLED_Flush();
    for (i = 0; i < 30; i++)
    {
      Delay_Ms(100);
      if (!Key_ConfirmDown())
      {
        held = 0;
        break;
      }
    }
    if (held)
    {
      Storage_ResetDefault(&s_store);
      OLED_Clear();
      PrintCentered(2, "PIN RESET", 1);
      PrintCentered(4, "NEW PIN: 1234", 0);
      OLED_Flush();
      Buzzer_Beep(60);
      Delay_Ms(1500);
      /* Wait until S1 is released so it is not seen as a confirm press. */
      for (i = 0; i < 50 && Key_ConfirmDown(); i++)
      {
        Delay_Ms(100);
      }
    }
  }

  /* Boot screen */
  OLED_Clear();
  PrintCentered(0, "PASSWORD BOX", 1);
  if (s_store.flashOk)
  {
    PrintCentered(2, "FLASH OK", 1);
  }
  else
  {
    PrintCentered(2, "FLASH ERR", 1);
  }
  PrintCentered(4, "HOLD S1 3S:RESET", 0);
  PrintCentered(5, "V13 SERVO 0-180", 0);
  if (s_store.usingDefault)
  {
    PrintCentered(6, "DEFAULT PIN: 1234", 0);
  }
  else
  {
    PrintCentered(6, "PIN LOADED", 0);
  }
  OLED_Flush();
  Delay_Ms(3000);

  if (s_store.failCount >= MAX_ATTEMPTS)
  {
    App_EnterState(ST_LOCKOUT);
    App_RefreshNow();
    Servo_SweepTo(SERVO_LOCK_ANGLE);
  }
  else
  {
    App_EnterState(ST_INPUT_PIN);
    App_RefreshNow();
    Servo_SweepTo(SERVO_LOCK_ANGLE);
  }

  s_lastScan = Delay_GetTick();
  s_lastFlush = Delay_GetTick();
  s_stateSince = Delay_GetTick();
}

void App_Task(void)
{
  uint32_t now = Delay_GetTick();
  uint8_t key;
  int8_t delta;

  if (now != s_lastScan)
  {
    s_lastScan = now;

    Encoder_Scan();
    key = Key_Scan();
    delta = Encoder_GetDelta();

    if (delta != 0)
    {
      App_OnEncoder(delta);
    }
    if (key != KEY_EVENT_NONE)
    {
      App_OnKey(key);
    }

    /* Key handlers may block (beep, servo sweep, flash write), so refresh
       the time base before evaluating state timeouts. */
    now = Delay_GetTick();
    s_lastScan = now;
    App_Tick(now);
  }

  if (s_dirty)
  {
    if (s_force || ((uint32_t)(Delay_GetTick() - s_lastFlush) >= DISPLAY_PERIOD_MS))
    {
      App_RefreshNow();
    }
  }
}
