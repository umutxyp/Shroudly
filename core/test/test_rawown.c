/* rawown (rawown.h): the engine's own program names. The connection lookup
 * itself needs Windows' TCP table and runs in the Windows lab
 * (tests/lab/advanced-windows.js: grow_own). */
#include "../src/rawown.h"
#include <stdio.h>

static int fails = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); fails++; } } while (0)

int main(void) {
  CHECK(rawown_engine_name("shroudly-core.exe") == 1);
  CHECK(rawown_engine_name("shroudly-core-adv.exe") == 1);
  CHECK(rawown_engine_name("SHROUDLY-CORE.EXE") == 1);
  CHECK(rawown_engine_name("Shroudly-Core") == 1);
  CHECK(rawown_engine_name("shroudly.exe") == 0);          /* the app itself makes its own requests */
  CHECK(rawown_engine_name("shroudly-cor") == 0);
  CHECK(rawown_engine_name("RiotClientServices.exe") == 0);
  CHECK(rawown_engine_name("chrome.exe") == 0);
  CHECK(rawown_engine_name("") == 0);
  CHECK(rawown_engine_name(NULL) == 0);
#ifndef _WIN32
  uint8_t ip[20] = { 0x45 }, tcp[20] = { 0 };
  CHECK(rawown_engine4(ip, tcp, 1) == 0);                   /* elsewhere: never */
#endif
  CHECK(rawown_engine4(NULL, NULL, 1) == 0);
  if (fails) { printf("test_rawown: %d failed\n", fails); return 1; }
  printf("test_rawown: all passed\n");
  return 0;
}
