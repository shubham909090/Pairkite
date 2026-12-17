// Test-only transport for the private offscreen fixture. No user input.
#include <stdio.h>
#include <unistd.h>
#include <libgen.h>
#include <stdlib.h>
#include <string.h>
int main(int count, char **args) {
    if (count < 2 || chdir(dirname(args[0]))) return 1;
    if (!strcmp(args[1],"snapshot") && count>2 && !strcmp(args[2],"--window-id=w-3") && chdir("native")) return 1;
    char draft[] = "requestXXXXXX", request[64], reply[64];
    int fd = mkstemp(draft);
    if (fd < 0) return 1;
    for (int i=1;i<count;i++) dprintf(fd,"%s%s",i==1?"":" ",args[i]);
    close(fd);
    snprintf(request,sizeof request,"%s.req",draft);
    snprintf(reply,sizeof reply,"%s.reply",draft);
    if (rename(draft,request)) return 1;
    for (int i=0;i<5000;i++) {
        FILE *f=fopen(reply,"r");
        if (f) {
            int c;
            while((c=fgetc(f))!=EOF) putchar(c);
            fclose(f);
            unlink(reply);
            return 0;
        }
        usleep(1000);
    }
    return 2;
}
