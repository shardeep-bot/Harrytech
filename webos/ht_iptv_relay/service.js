'use strict';
/* the webOS face of relay.js: the app calls open / stats / close over the TV's service bus */
var Service = require('webos-service');
var Relay = require('./relay.js');

var service = new Service('com.harrytech.iptv.relay'), awake = null;
function hold() { if (!awake) service.activityManager.create('ht-relay', function (a) { awake = a; }); }        // or the TV stops an idle service
function release() { if (awake) { var a = awake; awake = null; service.activityManager.complete(a); } }
var relay = new Relay({ onStop: release });

service.register('open', function (message) {
    var p = message.payload || {};
    hold();
    relay.open(p.url, p.agent, function (r) {
        message.respond(r ? { returnValue: true, id: r.id, url: r.url, node: process.version } : { returnValue: false, errorText: 'no stream address' });
    });
});
service.register('stats', function (message) { var s = relay.stats(); s.returnValue = true; message.respond(s); });
service.register('close', function (message) { relay.close((message.payload || {}).id); message.respond({ returnValue: true }); });
