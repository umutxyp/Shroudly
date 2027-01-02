#!/bin/bash

# Delete the link to the binary
# update-alternatives --remove <name> <path>: 'path' must be the registered alternative binary,
# not the generic symlink — see https://man7.org/linux/man-pages/man1/update-alternatives.1.html
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Remove and unload apparmor profile.
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  # Unload the profile from the running kernel before deleting the file so the
  # policy is not left enforced until the next reboot.  Mirror the chroot guard
  # used in the after-install script — live AppArmor operations are not
  # meaningful inside a chroot.
  # https://wiki.debian.org/AppArmor/HowToUse
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
# Shroudly: Advanced mode's permission kept (core/src/advpolkit.h): root's
# copy of its engine and the polkit rules, when Shroudly is removed. Not on
# an upgrade (deb: "upgrade" and the like; rpm: 1 or more left; pacman runs
# this only on a removal): the new version asks once more when its engine
# changed, and replaces them.
case "$1" in
  upgrade|failed-upgrade|abort-install|abort-upgrade|[1-9]) ;;
  *)
    rm -f /etc/polkit-1/rules.d/49-shroudly-advanced-*.rules \
      /etc/polkit-1/localauthority/50-local.d/shroudly-advanced-*.pkla \
      /usr/share/polkit-1/actions/me.codeshare.shroudly.advanced-kept.policy
    rm -rf /var/lib/shroudly-advanced /run/shroudly-advanced
    # "Consoles and TVs" (electron/home-setup.js, LINUX_UNDO): the ports it
    # opened, and who may listen on them, as they were before.
    home=/etc/sysctl.d/90-shroudly-home-devices.conf
    if [ -f "$home" ]; then
      for p in $(sed -n "s/^# firewalld //p" "$home"); do firewall-cmd -q --permanent --remove-port="$p" || true; firewall-cmd -q --remove-port="$p" || true; done 2>/dev/null
      for p in $(sed -n "s/^# ufw //p" "$home"); do ufw delete allow "$p" >/dev/null 2>&1 || true; done
      was=$(sed -n "s/^# was \([0-9][0-9]*\)$/\1/p" "$home")
      rm -f "$home"
      sysctl -q -w "net.ipv4.ip_unprivileged_port_start=${was:-1024}" >/dev/null 2>&1 || true
    fi
    ;;
esac
