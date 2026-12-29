// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

#include <linux/usb/ch9.h>
#include <linux/usbdevice_fs.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <cstdio>

int main() {
    // stdin pins the receiver opened by the capture process, not a reusable USB address.
    struct stat info {};
    usb_device_descriptor device {};
    usb_config_descriptor config {};
    if (fstat(STDIN_FILENO, &info) || !S_ISCHR(info.st_mode) ||
        read(STDIN_FILENO, &device, sizeof device) != sizeof device ||
        device.bDescriptorType != USB_DT_DEVICE || device.bNumConfigurations != 1 ||
        device.idVendor != 0x0bda || (device.idProduct != 0x2838 && device.idProduct != 0x2832) ||
        read(STDIN_FILENO, &config, sizeof config) != sizeof config ||
        config.bDescriptorType != USB_DT_CONFIG || !config.bNumInterfaces) {
        std::fputs("Not a supported RTL-SDR USB device\n", stderr);
        return 1;
    }
    // Never detach a kernel driver or interrupt another receiver that won the race.
    for (unsigned int i = 0; i < config.bNumInterfaces; ++i) {
        if (ioctl(STDIN_FILENO, USBDEVFS_CLAIMINTERFACE, &i) < 0) {
            std::perror("Cannot claim RTL-SDR interface");
            return 1;
        }
    }
    if (ioctl(STDIN_FILENO, USBDEVFS_RESET, 0) < 0) {
        std::perror("Cannot reset RTL-SDR");
        return 1;
    }
}
