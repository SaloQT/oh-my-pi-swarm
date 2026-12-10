@coordinator {{member}} stopped: the provider refused this account on {{model}} ("{{reason}}").
omp does not retry the request, on this account or another. Until omp restarts, no member of this swarm is started, added, revived or switched onto {{model}}.
{% if others %}
Also assigned to {{model}}, and stopping on their next request: {{others}}.
{% endif %}
Switch {{member}}{% if others %} and the others{% endif %} to another approved model with `swarm{action:"model", name, model}` (`swarm{action:"models"}` lists them), or ask the user which model to use.
